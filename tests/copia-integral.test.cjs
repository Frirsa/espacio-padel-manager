const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const path=require("node:path");
const os=require("node:os");
const crypto=require("node:crypto");
const {execFileSync}=require("node:child_process");
const ts=require("typescript");
const {PGlite}=require("@electric-sql/pglite");
const {zipSync,unzipSync,strToU8,strFromU8}=require("fflate");
const mod={exports:{}};
new Function("module","exports","require",ts.transpileModule(fs.readFileSync("lib/copiaIntegral.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText)(mod,mod.exports,require);
const {TABLAS_INTEGRALES,empaquetarCopiaIntegral}=mod.exports;
const owner="11111111-1111-4111-8111-111111111111",other="22222222-2222-4222-8222-222222222222";
const origen="https://example.supabase.co";
const migration=fs.readFileSync("supabase/migrations/20261231075108_copia_integral.sql","utf8");
const foto=strToU8("imagen de prueba");
const userSchema=`
 create role anon;create role authenticated;create role service_role;
 create schema auth;create schema storage;create schema extensions;
 create table auth.users(id uuid primary key,email text,is_anonymous boolean default false,created_at timestamptz default now(),updated_at timestamptz default now(),email_confirmed_at timestamptz default now());
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[],created_at timestamptz default now(),updated_at timestamptz default now());
 create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,metadata jsonb,created_at timestamptz default now(),updated_at timestamptz default now());
`;
async function fixture(db){
 await db.exec(userSchema);
 await db.query("insert into auth.users(id,email) values($1,$2)",[owner,"titular@example.invalid"]);
 for(const table of TABLAS_INTEGRALES){
  if(table.startsWith("google_drive_cierre_"))continue;
  const extra=table==="alumnos"?", foto_url text,nombre text":table==="monitores"?", usuario_id uuid references auth.users(id)":table==="pagos"?", importe numeric": "";
  await db.exec(`create table public."${table}"(id uuid primary key default gen_random_uuid()${extra});alter table public."${table}" enable row level security;`);
 }
 await db.exec(fs.readFileSync("supabase/migrations/20261229175000_google_drive_cierre.sql","utf8"));
 // create close tables directly, exactly as the production migration defines them; no close RPC necessary in this fixture
 await db.exec(`
 create table public.google_drive_cierre_config(usuario_id uuid primary key references auth.users(id),titular jsonb not null,siguiente_numero int not null,inicio_mes date not null,cron_hash text,activo boolean not null);
 create table public.google_drive_cierre_ejecuciones(usuario_id uuid references public.google_drive_cierre_config(usuario_id),mes date,estado text,lease uuid not null,bloqueado_hasta timestamptz,plan jsonb,detalle jsonb,completado_en timestamptz,primary key(usuario_id,mes));
 alter table public.google_drive_cierre_config enable row level security;alter table public.google_drive_cierre_ejecuciones enable row level security;
 revoke all on public.google_drive_cierre_config,public.google_drive_cierre_ejecuciones from public,anon,authenticated;
 grant select on public.alumnos to authenticated;
 create policy alumnos_test on public.alumnos for select to authenticated using (true);
 `);
 await db.query("insert into public.alumnos(foto_url,nombre) values($1,$2)",[origen+"/storage/v1/object/public/alumnos/uno.jpg","Ejemplo"]);
 await db.query("insert into public.monitores(usuario_id) values($1)",[owner]);
 await db.query("insert into public.pagos(importe) values(35.1234567890123456789012345)");
 await db.query("insert into public.google_drive_cierre_conexiones(usuario_id,refresh_cifrado,carpetas) values($1,$2,$3)",[owner,"SECRET_REFRESH".repeat(4),'{"Contabilidad EP":"sample"}']);
 await db.query("insert into public.google_drive_cierre_config values($1,'{}',597,'2026-10-01',$2,true)",[owner,"SECRET_CRON"]);
 await db.query("insert into public.google_drive_cierre_ejecuciones values($1,'2026-12-01','preparando',$2,now(),'{}','{}',null)",[owner,other]);
 await db.query("insert into storage.buckets(id,name,public) values('alumnos','alumnos',true)");
 await db.query("insert into storage.objects(bucket_id,name,metadata) values('alumnos','uno.jpg',$1)",[JSON.stringify({size:foto.length,mimetype:"image/jpeg",eTag:"test"})]);
 await db.exec(migration);
}
const call=async(db)=>(await db.query("select public.exportar_copia_integral() as r")).rows[0].r;
const codeZip=()=>zipSync({
 "VERSION_COPIA.json":strToU8('{"commit":"fixture"}'),
 "package.json":strToU8("{}"),"package-lock.json":strToU8("{}"),"app/copias/page.tsx":strToU8("test"),
 "docs/copia-integral.md":new Uint8Array(fs.readFileSync("docs/copia-integral.md")),
 "scripts/preparar_restauracion.py":new Uint8Array(fs.readFileSync("scripts/preparar_restauracion.py")),
 "scripts/restaurar_fotos.cjs":new Uint8Array(fs.readFileSync("scripts/restaurar_fotos.cjs")),
});
test("copia integral: solo titular, snapshot exacto sin credenciales, ZIP recuperable en otro PostgreSQL",async t=>{
 const db=new PGlite(); t.after(()=>db.close());await fixture(db);
 await db.exec("set role anon");
 await assert.rejects(call(db),/permission denied/i);
 await db.exec("reset role;set role authenticated");
 await assert.rejects(call(db),/no autorizada/i);
 await db.query("select set_config('request.jwt.claim.sub',$1,false)",[other]);
 await assert.rejects(call(db),/no autorizada/i);
 await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
 const snap=await call(db);
 assert.equal(Object.keys(snap.datos).length,20);assert.equal(snap.datos.alumnos.count,1);
 assert.ok(!JSON.stringify(snap.datos).includes("SECRET_REFRESH"));assert.ok(!JSON.stringify(snap.datos).includes("SECRET_CRON"));
 assert.equal(JSON.parse(snap.datos.google_drive_cierre_ejecuciones.rows[0]).lease,undefined);
 assert.ok(snap.datos.pagos.rows[0].includes("35.1234567890123456789012345"));
 const res=await empaquetarCopiaIntegral(snap,codeZip(),origen,async()=>foto,async()=>snap.esquema.objects);
 assert.equal(res.fotos,1);const files=unzipSync(res.bytes);assert.deepEqual(files["fotos/alumnos/uno.jpg"],foto);
 const checksum=strFromU8(files["SHA256SUMS.txt"]).trim().split("\n");
 for(const c of checksum){const [hash,name]=c.split("  ");assert.equal(crypto.createHash("sha256").update(files[name]).digest("hex"),hash);}
 const dest=fs.mkdtempSync(path.join(os.tmpdir(),"epm-integral-test-")); t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
 for(const [name,bytes] of Object.entries(files)){const p=path.join(dest,name);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,bytes);}
 execFileSync("python3",[path.join(dest,"preparar_restauracion.py")],{stdio:"pipe"});
 const fresh=new PGlite();t.after(()=>fresh.close());await fresh.exec(userSchema);
 await fresh.query("insert into auth.users(id,email) values($1,$2)",[other,"titular@example.invalid"]);
 const recovery=fs.readFileSync(path.join(dest,"restaurar_en_supabase_nuevo.sql"),"utf8");
 await fresh.exec(recovery);
 assert.equal((await fresh.query("select importe::text as importe from public.pagos")).rows[0].importe,"35.1234567890123456789012345");
 assert.equal((await fresh.query("select usuario_id from public.monitores")).rows[0].usuario_id,other);
 const cfg=(await fresh.query("select activo,cron_hash,siguiente_numero from public.google_drive_cierre_config")).rows[0];
 assert.deepEqual(cfg,{activo:false,cron_hash:null,siguiente_numero:597});
 assert.equal((await fresh.query("select estado from public.google_drive_cierre_ejecuciones")).rows[0].estado,"pendiente");
 assert.equal((await fresh.query("select count(*)::int as n from public.google_drive_cierre_conexiones")).rows[0].n,0);
 await assert.rejects(fresh.exec(recovery),/Restauración bloqueada/);
 await fresh.exec("rollback");
 // A missing file, altered table or changed inventory must not create a partial ZIP.
 await assert.rejects(empaquetarCopiaIntegral(snap,codeZip(),origen,async()=>new Uint8Array(0),async()=>snap.esquema.objects),/fotografía/);
 const changed=structuredClone(snap);changed.datos.pagos.rows[0]="{}";
 await assert.rejects(empaquetarCopiaIntegral(changed,codeZip(),origen,async()=>foto,async()=>snap.esquema.objects),/huella/);
 await assert.rejects(empaquetarCopiaIntegral(snap,codeZip(),origen,async()=>foto,async()=>[]),/cambiaron/);
 // Fail closed after a second account or an undocumented table appears.
 await db.exec("reset role");
 await db.query("insert into auth.users(id,email) values($1,$2)",[other,"otro@example.invalid"]);
 await db.exec("set role authenticated");
 await assert.rejects(call(db),/no autorizada/i);
 await db.exec("reset role");await db.query("delete from auth.users where id=$1",[other]);
 await db.exec("create table public.nueva_tabla(id int);set role authenticated");
 await assert.rejects(call(db),/esquema ha cambiado/i);
});
test("app copia rápida intacta; código privado, sin cache, token comprobado",()=>{
 const page=fs.readFileSync("app/copias/page.tsx","utf8"),route=fs.readFileSync("app/api/copias/codigo/route.ts","utf8");
 assert.match(page,/Descargar copia integral \(ZIP\)/);assert.match(page,/Descargar copia de seguridad/);assert.match(page,/Restaurar esta copia/);
 assert.match(route,/serverUser\(req\)/);assert.match(route,/copia_integral_autorizada/);assert.match(route,/private, no-store/);
 assert.ok(!route.includes("SERVICE_ROLE"));
});
