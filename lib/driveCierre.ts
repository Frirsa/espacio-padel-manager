import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";
export const DRIVE_ORIGIN = "https://manager.espaciopadel.com";
export const REDIRECT_URI = DRIVE_ORIGIN + "/api/drive/oauth/callback";
export const FOLDER_MIME = "application/vnd.google-apps.folder";
export const ROOT_LABEL = "CONTABILIDAD EP";
export const STATE_COOKIE = "__Secure-ep-drive-state";
export const PENDING_COOKIE = "__Secure-ep-drive-pending";
export const MONTHS = ["ENERO", "FEBRERO", "MARZO", "ABRIL", "MAYO", "JUNIO", "JULIO", "AGOSTO", "SEPTIEMBRE", "OCTUBRE", "NOVIEMBRE", "DICIEMBRE"];
export const SECTIONS = ["FACTURAS PISTAS", "INFORME MENSUAL", "LIQUIDACION MENSUAL IQL"] as const;
export type FolderMap = Record<string, string>;
type GoogleConfig = {client_id:string;client_secret:string;projectNumber:string;pickerKey:string};

export function googleConfig(): GoogleConfig {
  let obj: {web?: {client_id?:string;client_secret?:string;redirect_uris?:string[]}};
  try { obj=JSON.parse(process.env.GOOGLE_DRIVE_OAUTH_CLIENT_JSON||""); }
  catch { throw new Error("Conexión de Drive no configurada."); }
  const web=obj.web;
  const number=process.env.GOOGLE_DRIVE_PROJECT_NUMBER;
  const pickerKey=process.env.GOOGLE_DRIVE_PICKER_API_KEY;
  if (!web?.client_id||!web.client_secret||!number||!/^\d+$/.test(number)||!web.client_id.startsWith(number+"-")||!web.redirect_uris?.includes(REDIRECT_URI)||!pickerKey) {
    throw new Error("Configuración de Drive incompleta.");
  }
  return {client_id:web.client_id,client_secret:web.client_secret,projectNumber:number,pickerKey};
}

function key(config: GoogleConfig,purpose:string) {
  return Buffer.from(hkdfSync("sha256", Buffer.from(config.client_secret), Buffer.from(config.client_id), Buffer.from("ep-manager-drive/"+purpose), 32));
}
export function seal<T>(config:GoogleConfig,purpose:string,value:T):string {
  const iv=randomBytes(12);
  const c=createCipheriv("aes-256-gcm",key(config,purpose),iv);
  c.setAAD(Buffer.from(purpose));
  const body=Buffer.concat([c.update(JSON.stringify(value),"utf8"),c.final()]);
  return Buffer.concat([iv,c.getAuthTag(),body]).toString("base64url");
}
export function unseal<T>(config:GoogleConfig,purpose:string,value:string):T {
  if(typeof value!=="string"||value.length>16384) throw new Error("Autorización no válida.");
  const b=Buffer.from(value,"base64url");
  if(b.length<29) throw new Error("Autorización no válida.");
  const d=createDecipheriv("aes-256-gcm",key(config,purpose),b.subarray(0,12));
  d.setAAD(Buffer.from(purpose)); d.setAuthTag(b.subarray(12,28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)),d.final()]).toString("utf8")) as T;
}

export type OAuthState={userid:string;nonce:string;verifier:string;expires:number};
export function createOAuthState(userid:string):OAuthState {
  return {userid,nonce:randomBytes(32).toString("base64url"),verifier:randomBytes(48).toString("base64url"),expires:Date.now()+10*60_000};
}
export function verifyState(state:OAuthState,nonce:string|null,now=Date.now()) {
  if (!nonce||!state.userid||!state.verifier||state.expires<now) return false;
  const a=Buffer.from(state.nonce),b=Buffer.from(nonce);
  return a.length===b.length&&timingSafeEqual(a,b);
}
export function authorizationUrl(config:GoogleConfig,state:OAuthState) {
  const query=new URLSearchParams({client_id:config.client_id,redirect_uri:REDIRECT_URI,response_type:"code",scope:DRIVE_SCOPE,access_type:"offline",prompt:"consent select_account",state:state.nonce,code_challenge:createHash("sha256").update(state.verifier).digest("base64url"),code_challenge_method:"S256"});
  return "https://accounts.google.com/o/oauth2/v2/auth?"+query;
}
export function checkScope(scope:unknown) {
  // Reject unexpectedly broad grants, do not request or use other scopes.
  const scopes=typeof scope==="string"?scope.trim().split(/\s+/):[];
  return scopes.length===1&&scopes[0]===DRIVE_SCOPE;
}
type Grant={access_token:string;refresh_token?:string;scope?:string;expires_in?:number};
async function tokenRequest(config:GoogleConfig,params:Record<string,string>) {
  const r=await fetch("https://oauth2.googleapis.com/token",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({...params,client_id:config.client_id,client_secret:config.client_secret}),cache:"no-store"});
  if(!r.ok) throw new Error("Google no ha autorizado la conexión. Comprueba los permisos o vuelve a conectar.");
  const value=await r.json() as Grant;
  if(!value.access_token||(!(params.grant_type==="refresh_token" && value.scope===undefined)&&!checkScope(value.scope))) throw new Error("Google no concedió exclusivamente el permiso limitado de Drive.");
  return value;
}
export async function exchangeCode(config:GoogleConfig,code:string,verifier:string) {
  const grant=await tokenRequest(config,{grant_type:"authorization_code",code,code_verifier:verifier,redirect_uri:REDIRECT_URI});
  if (!grant.refresh_token) throw new Error("No se obtuvo una autorización renovable.");
  return grant.refresh_token;
}
export async function refresh(config:GoogleConfig,token:string) {
  return tokenRequest(config,{grant_type:"refresh_token",refresh_token:token});
}
export async function revoke(token:string) {
  const r=await fetch("https://oauth2.googleapis.com/revoke",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:new URLSearchParams({token}),cache:"no-store"});
  if(!r.ok) {const body=await r.json().catch(()=>({})); if(body.error!=="invalid_token")throw new Error("No se pudo revocar el permiso en Google; inténtalo de nuevo.");}
}
export const folderName=(month:string)=> {
  if(!/^\d{4}-(0[1-9]|1[0-2])$/.test(month))throw new Error("Mes no válido.");
  return month.slice(5)+" "+MONTHS[Number(month.slice(5))-1];
};
export function monthBefore(now=new Date()) {
  const parts=new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"2-digit",timeZone:"Europe/Madrid"}).formatToParts(now);
  const y=Number(parts.find(p=>p.type==="year")!.value),m=Number(parts.find(p=>p.type==="month")!.value);
  return `${m===1?y-1:y}-${String(m===1?12:m-1).padStart(2,"0")}`;
}
const normalized=(name:string)=>name.normalize("NFD").replace(/\p{Diacritic}/gu,"").trim().toUpperCase();
export type DriveFolder={id:string;name:string;mimeType:string;parents?:string[];trashed?:boolean;capabilities?:{canAddChildren?:boolean}};
export function validateFolder(folder:DriveFolder,path:string,map:FolderMap) {
  if(!folder.id||folder.trashed||folder.mimeType!==FOLDER_MIME||folder.capabilities?.canAddChildren!==true)throw new Error("Elige una carpeta de Drive en la que puedas archivar.");
  const parts=path.split("/");
  if(parts[0]!==ROOT_LABEL||parts.length>4)throw new Error("Ruta de contabilidad no válida.");
  if(parts.length>=2&&!/^20\d\d$/.test(parts[1]))throw new Error("Año no válido.");
  if(parts.length>=3&&!MONTHS.some((m,i)=>parts[2]===String(i+1).padStart(2,"0")+" "+m))throw new Error("Mes no válido.");
  if(parts.length===4&&!SECTIONS.some(s=>s===parts[3]))throw new Error("Carpeta de informe no válida.");
  if (normalized(folder.name)!==normalized(parts.at(-1)!))throw new Error("El nombre de la carpeta no coincide con "+parts.at(-1)+".");
  if(parts.length>1&&(!map[parts.slice(0,-1).join("/")]||!folder.parents?.includes(map[parts.slice(0,-1).join("/")])))throw new Error("La carpeta no está dentro del destino seleccionado.");
  if(map[path]&&map[path]!==folder.id)throw new Error("Ya se ha elegido otra carpeta para esa ruta; desconecta antes de cambiarla.");
  if(Object.entries(map).some(([p,id])=>p!==path&&id===folder.id))throw new Error("La carpeta ya está vinculada a otra ruta.");
}
const DRIVE_API="https://www.googleapis.com/drive/v3";
export async function getFolder(access:string,id:string):Promise<DriveFolder> {
  if(!/^[a-zA-Z0-9_-]{6,160}$/.test(id))throw new Error("Identificador de Drive no válido.");
  const r=await fetch(`${DRIVE_API}/files/${encodeURIComponent(id)}?fields=id,name,mimeType,parents,trashed,capabilities(canAddChildren)`,{headers:{Authorization:"Bearer "+access},cache:"no-store"});
  if(!r.ok)throw new Error("No tenemos acceso a esa carpeta. Selecciónala con Google.");
  return r.json();
}
export async function listExact(access:string,parent:string,name:string) {
  const esc=(s:string)=>s.replace(/\\/g,"\\\\").replace(/'/g,"\\'");
  const q=`'${esc(parent)}' in parents and name = '${esc(name)}' and trashed = false`;
  const r=await fetch(DRIVE_API+"/files?"+new URLSearchParams({q,fields:"nextPageToken,files(id,name,mimeType,md5Checksum,size,parents,trashed)",pageSize:"100"}),{headers:{Authorization:"Bearer "+access},cache:"no-store"});
  if(!r.ok)throw new Error("No se pudo comprobar el destino de Drive.");
  const data=await r.json() as {files?:Array<{id:string;name:string;mimeType:string;md5Checksum?:string;size?:string;parents?:string[]}>;nextPageToken?:string};
  if(data.nextPageToken)throw new Error("Demasiadas coincidencias en destino.");
  return data.files||[];
}
export async function uploadPdf(access:string,parent:string,name:string,bytes:Buffer) {
  const hash=createHash("md5").update(bytes).digest("hex");
  const existing=await listExact(access,parent,name);
  if(existing.length) {
    if(existing.length===1&&existing[0].mimeType==="application/pdf"&&existing[0].md5Checksum===hash)return {id:existing[0].id,reused:true};
    throw new Error("Ya existe un archivo con ese nombre y distinto contenido. No se sobrescribe.");
  }
  const boundary="epm-"+randomBytes(20).toString("hex");
  const meta=JSON.stringify({name,mimeType:"application/pdf",parents:[parent]});
  const body=Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`),bytes,Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const r=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,md5Checksum,parents,mimeType",{method:"POST",headers:{Authorization:"Bearer "+access,"Content-Type":`multipart/related; boundary=${boundary}`},body:new Uint8Array(body),cache:"no-store"});
  if(!r.ok)throw new Error("No se pudo guardar el PDF en Drive.");
  const saved=await r.json() as {id?:string;md5Checksum?:string;parents?:string[];mimeType?:string};
  if(!saved.id||saved.md5Checksum!==hash||saved.mimeType!=="application/pdf"||!saved.parents?.includes(parent))throw new Error("Drive no confirmó la integridad del archivo; revisa antes de repetir.");
  return {id:saved.id,reused:false};
}

// Assign a Drive identifier before sending any bytes. Persist in our ledger first;
// retries use the same identifier even when Drive accepted a request but its response was lost.
export async function generateDriveIds(access:string,count:number){
  if(!Number.isInteger(count)||count<1||count>100)throw new Error("Cantidad de archivos no válida.");
  const res=await fetch(DRIVE_API+"/files/generateIds?"+new URLSearchParams({count:String(count),space:"drive",type:"files"}),{headers:{Authorization:"Bearer "+access},cache:"no-store"});
  if(!res.ok)throw new Error("No se pudieron reservar identificadores de Drive.");
  const ids=(await res.json() as {ids?:string[]}).ids;
  if(!ids||ids.length!==count||new Set(ids).size!==count||ids.some(id=>!/^[a-zA-Z0-9_-]{6,160}$/.test(id)))throw new Error("Identificadores de Drive no válidos.");
  return ids;
}
export async function getDriveFile(access:string,id:string){
  if(!/^[a-zA-Z0-9_-]{6,160}$/.test(id))throw new Error("Identificador de Drive no válido.");
  const r=await fetch(DRIVE_API+"/files/"+encodeURIComponent(id)+"?fields=id,name,mimeType,parents,trashed,md5Checksum,capabilities(canAddChildren)",{headers:{Authorization:"Bearer "+access},cache:"no-store"});
  if(r.status===404)return null;
  if(!r.ok)throw new Error("No se pudo verificar un archivo de Drive.");
  return r.json() as Promise<DriveFolder&{md5Checksum?:string}>;
}
export async function ensureArchiveFolder(access:string,path:string,map:FolderMap,reservedId:string,allowCreate:boolean){
  const linked=map[path],parent=map[path.split("/").slice(0,-1).join("/")];
  if(linked){validateFolder(await getFolder(access,linked),path,map);return linked;}
  if(!parent)throw new Error("Falta vincular la carpeta superior.");
  const name=path.split("/").at(-1)!;
  const found=await listExact(access,parent,name);
  if(found.length>1)throw new Error("Hay carpetas duplicadas en Drive; requiere revisión.");
  if(found.length===1){const folder=await getFolder(access,found[0].id);validateFolder(folder,path,map);return folder.id;}
  if(!allowCreate)throw new Error("Vincula la carpeta contable ya existente antes de archivar.");
  const prior=await getDriveFile(access,reservedId);
  if(prior){validateFolder(prior,path,map);return prior.id;}
  const res=await fetch(DRIVE_API+"/files?fields=id,name,mimeType,parents,trashed,capabilities(canAddChildren)",{method:"POST",headers:{Authorization:"Bearer "+access,"Content-Type":"application/json"},body:JSON.stringify({id:reservedId,name,mimeType:FOLDER_MIME,parents:[parent]}),cache:"no-store"});
  if(!res.ok&&res.status!==409)throw new Error("No se pudo crear la carpeta de cierre.");
  const folder=await getFolder(access,reservedId);validateFolder(folder,path,map);return folder.id;
}
export async function uploadReservedPdf(access:string,parent:string,name:string,bytes:Buffer,id:string){
  const hash=createHash("md5").update(bytes).digest("hex");
  const matches=await listExact(access,parent,name);
  if(matches.length>1)throw new Error("Hay archivos duplicados; no se sobrescribe.");
  if(matches.length===1){
    const same=matches[0];
    if(same.mimeType==="application/pdf"&&same.md5Checksum===hash&&same.parents?.includes(parent))return {id:same.id,reused:true};
    throw new Error("Ya existe un archivo con ese nombre y distinto contenido. No se sobrescribe.");
  }
  const verify=(saved:Awaited<ReturnType<typeof getDriveFile>>)=>{
    if(!saved||saved.trashed||saved.name!==name||saved.md5Checksum!==hash||saved.mimeType!=="application/pdf"||!saved.parents?.includes(parent))throw new Error("Drive no confirmó la integridad del archivo; revisa antes de repetir.");
    return {id:saved.id,reused:true};
  };
  const existing=await getDriveFile(access,id);
  if(existing)return verify(existing);
  const boundary="epm-"+randomBytes(20).toString("hex");
  const meta=JSON.stringify({id,name,mimeType:"application/pdf",parents:[parent]});
  const body=Buffer.concat([Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/pdf\r\n\r\n`),bytes,Buffer.from(`\r\n--${boundary}--\r\n`)]);
  const r=await fetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart",{method:"POST",headers:{Authorization:"Bearer "+access,"Content-Type":`multipart/related; boundary=${boundary}`},body:new Uint8Array(body),cache:"no-store"});
  if(!r.ok&&r.status!==409)throw new Error("No se pudo guardar el PDF en Drive.");
  const saved=verify(await getDriveFile(access,id));
  return {...saved,reused:r.status===409};
}
