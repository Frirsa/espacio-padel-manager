-- A read-only recovery snapshot for the existing single-account installation.
-- No data writes, no table grants, no service role or OAuth credentials.
-- SECURITY DEFINER is necessary to read the private close ledger and Storage
-- metadata. All three entry points are closed to anon/PUBLIC and check the
-- single authenticated owner. No caller-supplied SQL or table identifiers.
create or replace function public.copia_integral_autorizada()
returns boolean language sql stable security definer set search_path = '' as $$
 select auth.uid() is not null
   and (select count(*) from auth.users) = 1
   and exists(select 1 from auth.users u where u.id=auth.uid() and not coalesce(u.is_anonymous,false));
$$;
revoke all on function public.copia_integral_autorizada() from public,anon,authenticated,service_role;
grant execute on function public.copia_integral_autorizada() to authenticated;

create or replace function public.copia_integral_fotos()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
 if not public.copia_integral_autorizada() then raise exception 'Copia no autorizada.' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object(
   'bucket_id',o.bucket_id,'name',o.name,'metadata',jsonb_build_object(
     'size',o.metadata->'size','eTag',o.metadata->'eTag','mimetype',o.metadata->'mimetype'),
   'created_at',o.created_at,'updated_at',o.updated_at) order by o.name)
   from storage.objects o where o.bucket_id='alumnos'),'[]'::jsonb);
end;
$$;
revoke all on function public.copia_integral_fotos() from public,anon,authenticated,service_role;
grant execute on function public.copia_integral_fotos() to authenticated;

create or replace function public.exportar_copia_integral()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
 expected constant text[] := array[
  'alumnos','bono_alumnos','bono_cobros','bonos','clase_alumnos','clases',
  'cobros_club','disponibilidad_horarios','google_calendar_borrados_pendientes',
  'google_drive_cierre_conexiones','google_drive_cierre_config','google_drive_cierre_ejecuciones',
  'grupo_alumnos','grupos','monitores','no_disponibilidades','pagos','series_clases','tarifas','ubicaciones'
 ];
 actual text[];
 t text;
 e text;
 r jsonb;
 all_data jsonb := '{}'::jsonb;
 schema_data jsonb;
 migrations_data jsonb := '[]'::jsonb;
begin
 if not public.copia_integral_autorizada() then raise exception 'Copia no autorizada.' using errcode='42501';end if;
 select array_agg(c.relname::text order by c.relname::text collate "C") into actual
 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relkind in ('r','p');
 -- Fail closed instead of silently omitting tables after future schema changes.
 if actual is distinct from expected then raise exception 'El esquema ha cambiado. Actualiza el formato de copia integral.';end if;
 if exists(select 1 from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('v','m','S'))
   or exists(select 1 from pg_catalog.pg_type t0 join pg_catalog.pg_namespace n on n.oid=t0.typnamespace where n.nspname='public' and t0.typtype in ('e','d'))
   or exists(select 1 from storage.buckets where id<>'alumnos')
 then raise exception 'Hay nuevos objetos que requieren actualizar la copia integral.';end if;
 foreach t in array expected loop
  -- Identifiers come only from the fixed constant above, not the caller.
  -- Explicit projections for the three sensitive integration tables. Never
  -- read a token, credential hash, or temporary lease into the backup.
  e := case t
    when 'google_drive_cierre_conexiones' then 'jsonb_build_object(''usuario_id'',z.usuario_id,''carpetas'',z.carpetas,''creado_en'',z.creado_en,''actualizado_en'',z.actualizado_en)'
    when 'google_drive_cierre_config' then 'jsonb_build_object(''usuario_id'',z.usuario_id,''titular'',z.titular,''siguiente_numero'',z.siguiente_numero,''inicio_mes'',z.inicio_mes,''activo'',z.activo)'
    when 'google_drive_cierre_ejecuciones' then 'jsonb_build_object(''usuario_id'',z.usuario_id,''mes'',z.mes,''estado'',z.estado,''bloqueado_hasta'',z.bloqueado_hasta,''plan'',z.plan,''detalle'',z.detalle,''completado_en'',z.completado_en)'
    else 'to_jsonb(z)' end;
  execute format('select jsonb_build_object(''rows'',coalesce(jsonb_agg(row_text order by row_text collate "C"),''[]''::jsonb),''count'',count(*),''sha256'',encode(sha256(convert_to(coalesce(string_agg(row_text||E''\n'','''' order by row_text collate "C"),''''),''UTF8'')),''hex'')) from (select (%s)::text row_text from public.%I z) q',e,t) into r;
  all_data:=all_data||jsonb_build_object(t,r);
 end loop;
 -- Only version/name, not the historical migration statements.
 if to_regclass('supabase_migrations.schema_migrations') is not null then
  execute 'select coalesce(jsonb_agg(jsonb_build_object(''version'',version,''name'',name) order by version),''[]''::jsonb) from supabase_migrations.schema_migrations' into migrations_data;
 end if;
 schema_data:=jsonb_build_object(
  'migrations',migrations_data,
  'columns',coalesce((select jsonb_agg(to_jsonb(q) order by q.tabla,q.pos) from (
   select c.relname as tabla,a.attname as columna,format_type(a.atttypid,a.atttypmod) as tipo,a.attnotnull as not_null,a.attidentity as identity,a.attgenerated as generated,pg_get_expr(d.adbin,d.adrelid) as default_expr,a.attnum as pos
   from pg_catalog.pg_attribute a join pg_catalog.pg_class c on c.oid=a.attrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace left join pg_catalog.pg_attrdef d on d.adrelid=c.oid and d.adnum=a.attnum
   where n.nspname='public' and c.relkind='r' and a.attnum>0 and not a.attisdropped) q),'[]'::jsonb),
  'tables',coalesce((select jsonb_agg(to_jsonb(q) order by q.tabla) from (
   select c.relname as tabla,c.relrowsecurity as rls,c.relforcerowsecurity as force_rls,obj_description(c.oid,'pg_class') as comment from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r') q),'[]'::jsonb),
  'constraints',coalesce((select jsonb_agg(to_jsonb(q) order by q.tabla,q.tipo,q.nombre) from (
   select c.relname as tabla,co.conname as nombre,co.contype as tipo,pg_get_constraintdef(co.oid,true) as definicion from pg_catalog.pg_constraint co join pg_catalog.pg_class c on c.oid=co.conrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname='public') q),'[]'::jsonb),
  'indexes',coalesce((select jsonb_agg(to_jsonb(q) order by q.tabla,q.nombre) from (
   select tb.relname as tabla,i.relname as nombre,pg_get_indexdef(i.oid) as definicion from pg_catalog.pg_index pi join pg_catalog.pg_class tb on tb.oid=pi.indrelid join pg_catalog.pg_class i on i.oid=pi.indexrelid join pg_catalog.pg_namespace n on n.oid=tb.relnamespace where n.nspname='public' and not exists(select 1 from pg_catalog.pg_constraint co where co.conindid=i.oid)) q),'[]'::jsonb),
  'types','[]'::jsonb,'sequences','[]'::jsonb,'views','[]'::jsonb,
  'functions',coalesce((select jsonb_agg(to_jsonb(q) order by q.nombre,q.argumentos) from (
   select p.proname as nombre,pg_get_function_identity_arguments(p.oid) as argumentos,pg_get_functiondef(p.oid) as definicion,r0.rolname as owner from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace join pg_catalog.pg_roles r0 on r0.oid=p.proowner where n.nspname='public' and p.prokind in ('f','p') and not exists(select 1 from pg_catalog.pg_depend d where d.classid='pg_catalog.pg_proc'::regclass and d.objid=p.oid and d.deptype='e')) q),'[]'::jsonb),
  'routine_acl',coalesce((select jsonb_agg(to_jsonb(q) order by q.nombre,q.argumentos) from (
   select p.proname as nombre,pg_get_function_identity_arguments(p.oid) as argumentos,p.proacl::text as acl from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind in ('f','p') and not exists(select 1 from pg_catalog.pg_depend d where d.classid='pg_catalog.pg_proc'::regclass and d.objid=p.oid and d.deptype='e')) q),'[]'::jsonb),
  'triggers',coalesce((select jsonb_agg(to_jsonb(q) order by q.esquema,q.tabla,q.nombre) from (
   select n.nspname as esquema,c.relname as tabla,tg.tgname as nombre,pg_get_triggerdef(tg.oid,true) as definicion,tg.tgenabled as enabled from pg_catalog.pg_trigger tg join pg_catalog.pg_class c on c.oid=tg.tgrelid join pg_catalog.pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not tg.tgisinternal) q),'[]'::jsonb),
  'policies',coalesce((select jsonb_agg(to_jsonb(q) order by q.schemaname,q.tablename,q.policyname) from (
   select schemaname,tablename,policyname,permissive,roles::text,cmd,qual,with_check from pg_catalog.pg_policies where schemaname='public' or (schemaname='storage' and tablename='objects')) q),'[]'::jsonb),
  'grants',coalesce((select jsonb_agg(to_jsonb(q) order by q.table_name,q.grantee,q.privilege_type) from (
   select table_schema,table_name,grantee,privilege_type,is_grantable from information_schema.role_table_grants where table_schema='public' and grantee in ('anon','authenticated','service_role','PUBLIC')) q),'[]'::jsonb),
  'extensions',coalesce((select jsonb_agg(to_jsonb(q) order by q.nombre) from (
   select ex.extname as nombre,ex.extversion as version,n.nspname as esquema from pg_catalog.pg_extension ex join pg_catalog.pg_namespace n on n.oid=ex.extnamespace) q),'[]'::jsonb),
  'bucket',coalesce((select jsonb_agg(to_jsonb(q) order by q.id) from (
   select id,name,public,file_size_limit,allowed_mime_types,created_at,updated_at from storage.buckets where id='alumnos') q),'[]'::jsonb),
  'objects',public.copia_integral_fotos(),
  'auth_users',coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'email',u.email,'created_at',u.created_at,'updated_at',u.updated_at,'email_confirmed_at',u.email_confirmed_at)) from auth.users u where u.id=auth.uid()),'[]'::jsonb)
 );
 return jsonb_build_object('format_version',1,'fecha',statement_timestamp(),'datos',all_data,'esquema',schema_data);
end;
$$;
revoke all on function public.exportar_copia_integral() from public,anon,authenticated,service_role;
grant execute on function public.exportar_copia_integral() to authenticated;
