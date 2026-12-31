// Solo para un Supabase de recuperación nuevo. No usar credenciales de producción.
const fs=require('node:fs/promises'), path=require('node:path'), crypto=require('node:crypto');
const {createClient}=require('@supabase/supabase-js');
const root=__dirname, fail=(msg)=>{throw Error(msg)}, sha=(b)=>crypto.createHash('sha256').update(b).digest('hex');
(async()=>{
 const source=JSON.parse(await fs.readFile(path.join(root,'manifiesto-copia.json'),'utf8')).origen_supabase;
 const url=(process.env.EPM_RECOVERY_SUPABASE_URL||'').replace(/\/$/,'');
 const key=process.env.EPM_RECOVERY_SERVICE_ROLE_KEY;
 if(!key||!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(url)||url===source||!process.argv.includes('--confirmar-destino-nuevo'))fail('Bloqueado: usar un proyecto NUEVO, distinto de producción y confirmarlo explícitamente.');
 const client=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const folder=path.join(root,'fotos');const files=JSON.parse(await fs.readFile(path.join(folder,'manifiesto.json'),'utf8'));
 const meta=JSON.parse(await fs.readFile(path.join(root,'esquema','objects.json'),'utf8'));
 const bucket=JSON.parse(await fs.readFile(path.join(root,'esquema','bucket.json'),'utf8'))[0];
 const storage=client.storage.from(bucket.id);
 const {data:existing,error:getError}=await client.storage.getBucket(bucket.id);
 if(getError&&!/not found/i.test(getError.message)&&getError.statusCode!=='404'&&getError.statusCode!==404)fail('No se pudo comprobar el bucket');
 if(!existing){const opt={public:bucket.public};if(bucket.file_size_limit!==null)opt.fileSizeLimit=bucket.file_size_limit;if(bucket.allowed_mime_types!==null)opt.allowedMimeTypes=bucket.allowed_mime_types;const {error}=await client.storage.createBucket(bucket.id,opt);if(error)fail('No se pudo crear el bucket: '+error.message);}
 else if(existing.public!==bucket.public)fail('El bucket existe con una privacidad diferente; revisar manualmente.');
 for(const f of files){
  if(!f.verified||f.bucket!==bucket.id||f.name.split('/').includes('..')||path.isAbsolute(f.name))fail('Manifiesto no válido');
  const data=await fs.readFile(path.join(folder,f.bucket,f.name));if(sha(data)!==f.sha256)fail('Archivo local corrupto');
  const current=await storage.download(f.name);
  if(current.data){if(sha(Buffer.from(await current.data.arrayBuffer()))!==f.sha256)fail('Ya existe una foto con contenido diferente; no se sobrescribe.');}
  else{const type=meta.find(x=>x.name===f.name)?.metadata?.mimetype||'application/octet-stream';const {error}=await storage.upload(f.name,data,{contentType:type,upsert:false});if(error)fail('No se pudo subir un objeto: '+error.message);}
  const check=await storage.download(f.name);if(check.error||sha(Buffer.from(await check.data.arrayBuffer()))!==f.sha256)fail('Verificación de archivo fallida');
 }
 const alumnos=(await fs.readFile(path.join(root,'datos','alumnos.jsonl'),'utf8')).split('\n').filter(Boolean).map(JSON.parse);
 let links=0;
 for(const a of alumnos){if(!a.foto_url)continue;if(!a.foto_url.startsWith(source+'/storage/v1/object/public/alumnos/'))fail('URL de foto inesperada');const newUrl=url+a.foto_url.slice(source.length);const {data,error}=await client.from('alumnos').select('foto_url').eq('id',a.id).single();if(error)fail('Alumno de recuperación ausente');if(data.foto_url===newUrl){links++;continue}if(data.foto_url!==a.foto_url)fail('El alumno ya tiene otro enlace; no se modifica.');const change=await client.from('alumnos').update({foto_url:newUrl}).eq('id',a.id).eq('foto_url',a.foto_url).select('id');if(change.error||change.data.length!==1)fail('No se pudo actualizar el enlace de recuperación');links++;}
 console.log('Fotos verificadas:',files.length,'enlaces:',links);
})().catch(e=>{console.error(e.message);process.exitCode=1;});
