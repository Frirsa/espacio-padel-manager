import {strToU8, strFromU8, unzipSync, zip, type Zippable} from "fflate";
import type {SupabaseClient} from "@supabase/supabase-js";

export const TABLAS_INTEGRALES=[
 "alumnos","bono_alumnos","bono_cobros","bonos","clase_alumnos","clases","cobros_club","disponibilidad_horarios",
 "google_calendar_borrados_pendientes","google_drive_cierre_conexiones","google_drive_cierre_config","google_drive_cierre_ejecuciones",
 "grupo_alumnos","grupos","monitores","no_disponibilidades","pagos","series_clases","tarifas","ubicaciones",
] as const;
const CREDENCIALES_EXCLUIDAS:Record<string,string[]>={google_drive_cierre_conexiones:["refresh_cifrado"],google_drive_cierre_config:["cron_hash"],google_drive_cierre_ejecuciones:["lease"]};
type Tabla={rows:string[];count:number;sha256:string};
type Foto={bucket_id:string;name:string;metadata:{size:number|string;eTag?:string;mimetype?:string};created_at:string;updated_at:string};
export type SnapshotIntegral={format_version:number;fecha:string;datos:Record<string,Tabla>;esquema:Record<string,unknown[]>};
const fotoPath=(f:Foto)=>{
 if(f.bucket_id!=="alumnos"||!f.name||f.name.includes("\\")||f.name.split("/").some(p=>!p||p===".."||p==="."||p.includes("\0")))throw new Error("Ruta de fotografía no válida. No se ha generado una copia incompleta.");
 return "fotos/alumnos/"+f.name;
};
const stringify=(x:unknown)=>JSON.stringify(x,null,2);
export async function sha256(bytes:Uint8Array):Promise<string>{
 const copy=new Uint8Array(bytes);
 const hash=await crypto.subtle.digest("SHA-256",copy);
 return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
}
async function zipAsync(files:Zippable):Promise<Uint8Array>{
 return new Promise((resolve,reject)=>zip(files,{level:6},(error,result)=>error?reject(error):resolve(result)));
}
export async function empaquetarCopiaIntegral(
 snapshot:SnapshotIntegral,codigo:Uint8Array,origen:string,
 obtenerFoto:(f:Foto)=>Promise<Uint8Array>,
 confirmarFotos:()=>Promise<Foto[]>,
 progreso:(texto:string)=>void=()=>{},
):Promise<{bytes:Uint8Array;registros:number;fotos:number;fecha:string}>{
 if(snapshot?.format_version!==1||!snapshot.datos||!snapshot.esquema||!Number.isFinite(Date.parse(snapshot.fecha)))throw new Error("El formato de la copia no es compatible.");
 if(Object.keys(snapshot.datos).sort().join(",")!==[...TABLAS_INTEGRALES].sort().join(","))throw new Error("Faltan tablas o el esquema ha cambiado. No se ha generado una copia incompleta.");
 if(!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(origen))throw new Error("No se pudo identificar el proyecto de origen.");
 const requerido=["columns","tables","constraints","indexes","types","sequences","views","functions","routine_acl","triggers","policies","grants","extensions","bucket","objects","auth_users","migrations"];
 if(requerido.some(k=>!Array.isArray(snapshot.esquema[k]))||snapshot.esquema.auth_users.length!==1||snapshot.esquema.bucket.length!==1)throw new Error("Faltan los datos necesarios para recuperar la aplicación.");
 const tablasEsquema=(snapshot.esquema.tables as {tabla:string}[]).map(t=>t.tabla).sort();
 if(tablasEsquema.join(",")!==[...TABLAS_INTEGRALES].sort().join(","))throw new Error("No coincide el esquema con los datos.");
 const fuentes=unzipSync(codigo);
 for(const requerido of ["VERSION_COPIA.json","package.json","package-lock.json","app/copias/page.tsx","docs/copia-integral.md","scripts/preparar_restauracion.py","scripts/restaurar_fotos.cjs"]){
  if(!fuentes[requerido])throw new Error("Faltan archivos de la aplicación. No se ha generado una copia incompleta.");
 }
 const version=JSON.parse(strFromU8(fuentes["VERSION_COPIA.json"]));
 const files:Record<string,Uint8Array>={};
 files["codigo-produccion.zip"]=codigo;files["LEEME_PRIMERO.md"]=fuentes["docs/copia-integral.md"];
 files["preparar_restauracion.py"]=fuentes["scripts/preparar_restauracion.py"];files["restaurar_fotos.cjs"]=fuentes["scripts/restaurar_fotos.cjs"];
 let registros=0; const datosManifest=[];
 for(const nombre of TABLAS_INTEGRALES){
  const t=snapshot.datos[nombre];
  if(!Array.isArray(t?.rows)||t.count!==t.rows.length)throw new Error("No coincide el número de registros de "+nombre+".");
  for(const raw of t.rows){
   if(typeof raw!=="string"||raw.includes("\n"))throw new Error("Registro no válido en "+nombre+".");
   const obj=JSON.parse(raw);
   if(!obj||typeof obj!=="object"||Array.isArray(obj)||(CREDENCIALES_EXCLUIDAS[nombre]||[]).some(k=>k in obj))throw new Error("Se ha detectado un dato de configuración que no debe exportarse.");
  }
  const bytes=strToU8(t.rows.length?t.rows.join("\n")+"\n":"");
  if(await sha256(bytes)!==t.sha256)throw new Error("No coincide la huella de "+nombre+".");
  files["datos/"+nombre+".jsonl"]=bytes;
  registros+=t.count;datosManifest.push({table:nombre,rows:t.count,sha256:t.sha256,verified:true,excluded_fields:CREDENCIALES_EXCLUIDAS[nombre]||[]});
 }
 files["datos/manifiesto.json"]=strToU8(stringify(datosManifest));
 for(const k of requerido)files["esquema/"+k+".json"]=strToU8(stringify(snapshot.esquema[k]));
 const fotos=snapshot.esquema.objects as Foto[];
 const rutas=new Set(fotos.map(fotoPath));
 if(rutas.size!==fotos.length)throw new Error("La lista de fotografías contiene duplicados.");
 // Verify every photo linked by a student is included, not merely the number downloaded.
 for(const raw of snapshot.datos.alumnos.rows){
  const {foto_url}=JSON.parse(raw);
  if(!foto_url)continue;
  const u=new URL(foto_url);
  if(u.origin!==origen||!u.pathname.startsWith("/storage/v1/object/public/alumnos/"))throw new Error("Hay una fotografía enlazada que no pertenece al almacenamiento de esta aplicación.");
  const name=decodeURIComponent(u.pathname.slice("/storage/v1/object/public/alumnos/".length));
  if(!rutas.has("fotos/alumnos/"+name))throw new Error("Hay una fotografía enlazada que falta en el almacenamiento.");
 }
 const manifestFotos:{bucket:string;name:string;bytes:number;sha256:string;verified:boolean}[]=[];
 let actual=0;
 for(let i=0;i<fotos.length;i+=4){
  const batch=await Promise.all(fotos.slice(i,i+4).map(async f=>{
   const ruta=fotoPath(f),size=Number(f.metadata.size);
   if(f.metadata.size===null||f.metadata.size===undefined||!Number.isSafeInteger(size)||size<0)throw new Error("No se conoce el tamaño de una fotografía.");
   let result:Uint8Array|undefined;
   for(let intento=0;intento<2;intento++){try{const bytes=await obtenerFoto(f);if(bytes.byteLength!==size)throw new Error("Tamaño incorrecto");result=bytes;break;}catch{if(intento===1)throw new Error("No se pudo verificar una fotografía. No se ha generado una copia incompleta.");}}
   if(!result)throw new Error("Falta una fotografía.");
   files[ruta]=result;
   return {bucket:f.bucket_id,name:f.name,bytes:result.byteLength,sha256:await sha256(result),verified:true};
  }));
  manifestFotos.push(...batch);actual+=batch.length;progreso("Verificando fotografías: "+actual+" de "+fotos.length+"…");
 }
 const actuales=await confirmarFotos();
 const firma=(list:Foto[])=>JSON.stringify(list.map(f=>[f.bucket_id,f.name,f.metadata.size,f.metadata.eTag??null,f.updated_at]).sort((a,b)=>String(a[1]).localeCompare(String(b[1]))));
 if(!Array.isArray(actuales)||firma(actuales)!==firma(fotos))throw new Error("Las fotografías cambiaron mientras se creaba la copia. Vuelve a intentarlo.");
 files["fotos/manifiesto.json"]=strToU8(stringify(manifestFotos));
 files["manifiesto-copia.json"]=strToU8(stringify({aplicacion:"Espacio Pádel Manager",version_formato:1,fecha:snapshot.fecha,origen_supabase:origen,version_codigo:version,tablas:TABLAS_INTEGRALES.length,registros,fotos:fotos.length,credenciales_incluidas:false}));
 progreso("Comprimiendo y verificando el archivo…");
 const checksum=[];
 for(const nombre of Object.keys(files).sort())checksum.push(await sha256(files[nombre])+"  "+nombre);
 files["SHA256SUMS.txt"]=strToU8(checksum.join("\n")+"\n");
 const zipFiles:Zippable={};
 for(const [name,bytes] of Object.entries(files))zipFiles[name]=[bytes,{level:name.endsWith(".zip")||name.startsWith("fotos/alumnos/")?0:6}];
 return {bytes:await zipAsync(zipFiles),registros,fotos:fotos.length,fecha:snapshot.fecha};
}
export async function generarCopiaIntegral(supabase:SupabaseClient,progreso:(texto:string)=>void){
 progreso("Comprobando la sesión y recopilando los datos…");
 const {data:session,error:sessionError}=await supabase.auth.getSession();
 if(sessionError||!session.session?.access_token)throw new Error("Inicia sesión antes de generar la copia.");
 const token=session.session.access_token;
 const {data,error}=await supabase.rpc("exportar_copia_integral");
 if(error||!data)throw new Error(error?.code==="42501"?"Copia no autorizada.":"No se pudo consultar la copia integral. Puede ser necesario actualizar Manager.");
 progreso("Recuperando el código de la versión publicada…");
 const codeResponse=await fetch("/api/copias/codigo",{headers:{Authorization:"Bearer "+token},cache:"no-store"});
 if(!codeResponse.ok)throw new Error("No se pudo recuperar el código de esta versión.");
 const codigo=new Uint8Array(await codeResponse.arrayBuffer());
 const origen=(process.env.NEXT_PUBLIC_SUPABASE_URL||"").replace(/\/$/,"");
 return empaquetarCopiaIntegral(data as SnapshotIntegral,codigo,origen,async f=>{
  // The bucket currently has public object URLs. Get only exact names from the
  // authorized inventory, no external URLs or other buckets.
  const {data:{publicUrl}}=supabase.storage.from("alumnos").getPublicUrl(f.name);
  const response=await fetch(publicUrl,{cache:"no-store"});
  if(!response.ok)throw new Error("Foto no disponible");
  return new Uint8Array(await response.arrayBuffer());
 },async()=>{
  const {data,error}=await supabase.rpc("copia_integral_fotos");
  if(error||!Array.isArray(data))throw new Error("No se pudo comprobar el inventario final de fotos.");
  return data as Foto[];
 },progreso);
}
