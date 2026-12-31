"""Genera un SQL para un Supabase NUEVO a partir de la copia ZIP descomprimida.
No abre conexiones ni toca producción. Python 3, sin dependencias externas.
"""
import json,pathlib,uuid,hashlib
R=pathlib.Path(__file__).parent
def load(name): return json.loads((R/'esquema'/f'{name}.json').read_text(encoding='utf-8'))
def rows(name): return [json.loads(s) for s in (R/'datos'/f'{name}.jsonl').read_text(encoding='utf-8').splitlines()]
def ident(s): return '"'+s.replace('"','""')+'"'
def lit(s): return "'"+s.replace("'","''")+"'"
def table(t): return 'public.'+ident(t)
def jlit(x):
 s=json.dumps(x,ensure_ascii=False,separators=(',',':'))
 marker='$respaldo_'+uuid.uuid4().hex+'$'
 assert marker not in s
 return marker+s+marker+'::jsonb'
# Verify all declared file hashes before generating any restoration.
for line in (R/'SHA256SUMS.txt').read_text(encoding='utf-8').splitlines():
 expected,name=line.split('  ',1)
 target=(R/name).resolve()
 assert target.is_relative_to(R.resolve()) and target.is_file(), 'Ruta incorrecta'
 assert hashlib.sha256(target.read_bytes()).hexdigest()==expected,'Archivo alterado: '+name
tables=load('tables'); columns=load('columns'); cons=load('constraints'); funcs=load('functions'); acl=load('routine_acl'); users=load('auth_users')
assert len(users)==1 and users[0]['email'],'Crear primero la cuenta del titular y revisar el mapa.'
owner=users[0]; oldid=owner['id']; email=owner['email']
sql=['-- SOLO EN PROYECTO NUEVO. Copia de recuperación Espacio Padel Manager','BEGIN;','SET LOCAL search_path = public, extensions, pg_catalog;','SET LOCAL check_function_bodies = off;']
names=', '.join(lit(t['tabla']) for t in tables)
sql.append(f"DO $pre$ BEGIN IF EXISTS(SELECT 1 FROM information_schema.tables WHERE table_schema='public' AND table_name IN ({names})) THEN RAISE EXCEPTION 'Restauración bloqueada: ya existen tablas de Manager'; END IF; IF (SELECT count(*) FROM auth.users WHERE lower(email)=lower({lit(email)}))<>1 THEN RAISE EXCEPTION 'Crear primero la cuenta del titular en Auth y verificar su correo'; END IF; END $pre$;")
sql.append(f"CREATE TEMP TABLE epm_owner_map ON COMMIT DROP AS SELECT {lit(oldid)}::uuid AS old_id,id AS new_id FROM auth.users WHERE lower(email)=lower({lit(email)});")
for t in tables:
 name=t['tabla']; cdefs=[]
 for c in [c for c in columns if c['tabla']==name]:
  x=ident(c['columna'])+' '+c['tipo']
  if c['identity']:x+=' GENERATED '+('ALWAYS' if c['identity']=='a' else 'BY DEFAULT')+' AS IDENTITY'
  elif c['generated']:x+=' GENERATED ALWAYS AS ('+c['default_expr']+') STORED'
  elif c['default_expr'] is not None:x+=' DEFAULT '+c['default_expr']
  if c['not_null']:x+=' NOT NULL'
  cdefs.append(x)
 sql.append('CREATE TABLE '+table(name)+' (\n  '+',\n  '.join(cdefs)+'\n);')
 sql.append('ALTER TABLE '+table(name)+' ENABLE ROW LEVEL SECURITY;')
# Use the original row JSON strings; do not round numeric values via Python float.
for t in tables:
 name=t['tabla']; raw=(R/'datos'/f'{name}.jsonl').read_text(encoding='utf-8').splitlines()
 if name=='google_drive_cierre_conexiones' or not raw:continue
 data='['+','.join(raw)+']'
 marker='$respaldo_'+uuid.uuid4().hex+'$';assert marker not in data
 value=marker+data+marker+'::jsonb'
 if name=='google_drive_cierre_config':
  value="(SELECT jsonb_agg(x||jsonb_build_object('activo',false,'cron_hash',null)) FROM jsonb_array_elements("+value+") x)"
 if name=='google_drive_cierre_ejecuciones':
  value="(SELECT jsonb_agg(x||jsonb_build_object('estado',CASE x->>'estado' WHEN 'preparando' THEN 'pendiente' ELSE x->>'estado' END,'lease',gen_random_uuid(),'bloqueado_hasta','1970-01-01T00:00:00+00:00')) FROM jsonb_array_elements("+value+") x)"
 sql.append('INSERT INTO '+table(name)+' SELECT * FROM jsonb_populate_recordset(NULL::'+table(name)+', '+value+');')
for t in ['monitores','google_drive_cierre_config','google_drive_cierre_ejecuciones']:
 sql.append(f'UPDATE {table(t)} SET usuario_id=(SELECT new_id FROM epm_owner_map) WHERE usuario_id=(SELECT old_id FROM epm_owner_map);')
for c in sorted((c for c in cons if c['tipo']!='t'),key=lambda c:c['tipo']=='f'):
 sql.append('ALTER TABLE '+table(c['tabla'])+' ADD CONSTRAINT '+ident(c['nombre'])+' '+c['definicion']+';')
for i in load('indexes'):sql.append(i['definicion']+';')
for f in funcs:
 if f['nombre']=='rls_auto_enable':continue
 sql.append(f['definicion'].rstrip().rstrip(';')+';')
for t in load('triggers'):
 if t['esquema']=='public':
  sql.append(t['definicion'].rstrip(';')+';')
  if t['enabled']!='O':sql.append('ALTER TABLE '+table(t['tabla'])+' '+{'D':'DISABLE','R':'ENABLE REPLICA','A':'ENABLE ALWAYS'}[t['enabled']]+' TRIGGER '+ident(t['nombre'])+';')
photo=['-- Ejecutar solo en destino nuevo, tras crear el bucket alumnos. Revisar privacidad de las fotografías.']
for p in load('policies'):
 role=', '.join('PUBLIC' if r=='public' else ident(r) for r in p['roles'].strip('{}').split(','))
 s=f'CREATE POLICY {ident(p["policyname"])} ON {ident(p["schemaname"])}.{ident(p["tablename"])} AS {p["permissive"]} FOR {p["cmd"]} TO {role}'
 if p['qual'] is not None:s+=' USING ('+p['qual']+')'
 if p['with_check'] is not None:s+=' WITH CHECK ('+p['with_check']+')'
 (sql if p['schemaname']=='public' else photo).append(s+';')
for t in tables:
 name=t['tabla'];sql.append('REVOKE ALL ON TABLE '+table(name)+' FROM PUBLIC, anon, authenticated, service_role;')
 if t['force_rls']:sql.append('ALTER TABLE '+table(name)+' FORCE ROW LEVEL SECURITY;')
 if t['comment'] is not None:sql.append('COMMENT ON TABLE '+table(name)+' IS '+lit(t['comment'])+';')
for g in load('grants'):
 role='PUBLIC' if g['grantee']=='PUBLIC' else ident(g['grantee'])
 sql.append(f'GRANT {g["privilege_type"]} ON TABLE {table(g["table_name"])} TO {role}'+(' WITH GRANT OPTION' if g['is_grantable']=='YES' else '')+';')
for a in acl:
 if a['nombre']=='rls_auto_enable':continue
 sig='public.'+ident(a['nombre'])+'('+a['argumentos']+')'
 sql.append('REVOKE ALL ON FUNCTION '+sig+' FROM PUBLIC, anon, authenticated, service_role;')
 roles=['PUBLIC'] if a['acl'] is None else [v.split('=')[0] for v in a['acl'].strip('{}').split(',') if '=X' in v and v.split('=')[0]!='postgres']
 for r in roles:
  role='PUBLIC' if r in ['', 'PUBLIC'] else ident(r)
  sql.append('GRANT EXECUTE ON FUNCTION '+sig+' TO '+role+';')
sql.append('COMMIT;')
(R/'restaurar_en_supabase_nuevo.sql').write_text('\n\n'.join(sql)+'\n',encoding='utf-8')
(R/'esquema/politicas_fotos.sql').write_text('\n'.join(photo)+'\n',encoding='utf-8')
print('SQL generado para',len(tables),'tablas. Usar exclusivamente un proyecto nuevo.')
