const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
const crypto=require("node:crypto");
const {PGlite}=require("@electric-sql/pglite");
const mod={exports:{}};
new Function("module","exports","require",ts.transpileModule(fs.readFileSync("lib/driveCierre.ts","utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(mod,mod.exports,require);
const h=mod.exports;
const config={client_id:"123-test.apps.googleusercontent.com",client_secret:"fake-test-client-secret",projectNumber:"123",pickerKey:"not-real"};
const owner="11111111-1111-4111-8111-111111111111";
const other="22222222-2222-4222-8222-222222222222";
test("OAuth pide solo drive.file, autorización offline, PKCE y URI exacta",()=>{
 const state=h.createOAuthState(owner),u=new URL(h.authorizationUrl(config,state));
 assert.equal(u.origin,"https://accounts.google.com");
 assert.equal(u.searchParams.get("scope"),h.DRIVE_SCOPE);
 assert.equal(u.searchParams.get("access_type"),"offline");
 assert.equal(u.searchParams.get("redirect_uri"),h.REDIRECT_URI);
 assert.equal(u.searchParams.get("code_challenge_method"),"S256");
 assert.equal(u.searchParams.get("code_challenge"),crypto.createHash("sha256").update(state.verifier).digest("base64url"));
 assert(h.verifyState(state,state.nonce));assert(!h.verifyState(state,"wrong"));assert(!h.verifyState(state,state.nonce,state.expires+1));
 assert(!h.checkScope(h.DRIVE_SCOPE+" https://www.googleapis.com/auth/drive"));assert(h.checkScope(h.DRIVE_SCOPE));
});
test("el token cifrado no contiene el original; no sirve a otro usuario ni con otro propósito",()=>{
 const value="refresh-secret-example",sealed=h.seal(config,"refresh:"+owner,value);
 assert(!sealed.includes(value));assert.equal(h.unseal(config,"refresh:"+owner,sealed),value);
 assert.throws(()=>h.unseal(config,"refresh:"+other,sealed));
 assert.throws(()=>h.unseal(config,"pending",sealed));
 assert.throws(()=>h.unseal(config,"refresh:"+owner,Buffer.from(sealed,"base64url").map((x,i)=>i===17?x^1:x).toString("base64url")));
});
test("fecha del cierre anterior en Madrid, incluso año nuevo y cambio horario",()=>{
 assert.equal(h.monthBefore(new Date("2026-12-31T23:02:00Z")),"2026-12");
 assert.equal(h.monthBefore(new Date("2027-01-31T23:05:00Z")),"2027-01");
 assert.equal(h.monthBefore(new Date("2027-06-30T22:05:00Z")),"2027-06");
 assert.equal(h.folderName("2027-01"),"01 ENERO");
});
const f=(id,name,parents=[])=>({id,name,parents,mimeType:h.FOLDER_MIME,capabilities:{canAddChildren:true}});
test("solo se vinculan carpetas seleccionadas, con nombre y padre correctos, sin cambiar un destino",()=>{
 const root=h.ROOT_LABEL,map={[root]:"rootid",[root+"/2026"]:"yearid",[root+"/2026/10 OCTUBRE"]:"octid"};
 assert.doesNotThrow(()=>h.validateFolder(f("rootid","Contabilidad EP"),root,{}));
 assert.doesNotThrow(()=>h.validateFolder(f("yearid","2026",["rootid"]),root+"/2026",map));
 assert.doesNotThrow(()=>h.validateFolder(f("reports","INFORME MENSUAL",["octid"]),root+"/2026/10 OCTUBRE/INFORME MENSUAL",map));
 assert.throws(()=>h.validateFolder(f("reports","INFORME MENSUAL",["wrong"]),root+"/2026/10 OCTUBRE/INFORME MENSUAL",map),/destino/);
 assert.throws(()=>h.validateFolder(f("otherroot","CONTABILIDAD EP"),root,map),/otra carpeta/);
 assert.throws(()=>h.validateFolder(f("reports","Documentos",["octid"]),root+"/2026/10 OCTUBRE/INFORME MENSUAL",map),/nombre/);
 assert.throws(()=>h.validateFolder({...f("reports","INFORME MENSUAL",["octid"]),capabilities:{canAddChildren:false}},root+"/2026/10 OCTUBRE/INFORME MENSUAL",map));
 assert.throws(()=>h.validateFolder(f("x","SECRETA",["rootid"]),"OTRA/SECRETA",map));
});
test("subida de PDF comprueba hash y carpeta y reutiliza duplicado idéntico",async t=>{
 const old=global.fetch;t.after(()=>global.fetch=old);
 const bytes=Buffer.from("%PDF-dummy"),hash=crypto.createHash("md5").update(bytes).digest("hex");
 let uploads=0,list=[];
 global.fetch=async (url,opt)=>{
  assert.equal(opt.headers.Authorization,"Bearer scoped-test");
  const parsed=new URL(url);
  if(parsed.pathname==="/drive/v3/files"){assert(parsed.searchParams.get("q").includes("'rootid' in parents"));return Response.json({files:list});}
  assert.equal(parsed.pathname,"/upload/drive/v3/files");assert.equal(opt.method,"POST");uploads++;
  assert(Buffer.from(opt.body).includes(bytes));list=[{id:"file1",mimeType:"application/pdf",md5Checksum:hash}];
  return Response.json({id:"file1",mimeType:"application/pdf",md5Checksum:hash,parents:["rootid"]});
 };
 assert.deepEqual(await h.uploadPdf("scoped-test","rootid","prueba.pdf",bytes),{id:"file1",reused:false});
 assert.deepEqual(await h.uploadPdf("scoped-test","rootid","prueba.pdf",bytes),{id:"file1",reused:true});
 assert.equal(uploads,1);
 await assert.rejects(h.uploadPdf("scoped-test","rootid","prueba.pdf",Buffer.from("other")),/No se sobrescribe/);
 assert.equal(uploads,1);
});
test("las filas de autorización solo son visibles y editables por su propietario",async t=>{
 const db=new PGlite();t.after(()=>db.close());
 await db.exec(`create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('test.userid',true),'')::uuid $$;
 grant usage on schema auth to authenticated; grant execute on function auth.uid() to authenticated;
 insert into auth.users values ('${owner}'),('${other}');`);
 await db.exec(fs.readFileSync("supabase/migrations/20261229175000_google_drive_cierre.sql","utf8"));
 await db.exec("set role authenticated");await db.query("select set_config('test.userid',$1,false)",[owner]);
 await db.query("insert into public.google_drive_cierre_conexiones(usuario_id,refresh_cifrado) values($1, $2)",[owner,"x".repeat(80)]);
 await assert.rejects(db.query("insert into public.google_drive_cierre_conexiones(usuario_id,refresh_cifrado) values($1,$2)",[other,"x".repeat(80)]),/row-level security/);
 await db.query("select set_config('test.userid',$1,false)",[other]);
 assert.equal((await db.query("select * from public.google_drive_cierre_conexiones")).rows.length,0);
 assert.equal((await db.query("update public.google_drive_cierre_conexiones set carpetas='{}' returning usuario_id")).rows.length,0);
 await db.exec("reset role; set role anon");
 await assert.rejects(db.query("select * from public.google_drive_cierre_conexiones"),/permission denied/);
});
test("archivado reservado: reintento tras respuesta perdida conserva el ID y no sobrescribe",async t=>{
 const old=global.fetch;t.after(()=>global.fetch=old);
 const bytes=Buffer.from("%PDF-dummy"),hash=crypto.createHash("md5").update(bytes).digest("hex");
 const id="id_persistente",parent="rootid",name="Informe.pdf";let saved=null,uploads=0;
 global.fetch=async (url,opt)=>{
  const u=new URL(url);
  if(u.pathname==="/drive/v3/files")return Response.json({files:saved?[saved]:[]});
  if(u.pathname==="/drive/v3/files/"+id)return saved?Response.json(saved):new Response("",{status:404});
  assert.equal(u.pathname,"/upload/drive/v3/files");uploads++;assert(Buffer.from(opt.body).includes(Buffer.from(id)));
  saved={id,name,mimeType:"application/pdf",parents:[parent],md5Checksum:hash};
  throw new Error("respuesta perdida");
 };
 await assert.rejects(h.uploadReservedPdf("scoped-test",parent,name,bytes,id),/respuesta perdida/);
 assert.deepEqual(await h.uploadReservedPdf("scoped-test",parent,name,bytes,id),{id,reused:true});
 assert.equal(uploads,1);
 await assert.rejects(h.uploadReservedPdf("scoped-test",parent,name,Buffer.from("other"),id),/No se sobrescribe/);
});
