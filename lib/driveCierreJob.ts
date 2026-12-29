import {createHash,randomUUID} from "node:crypto";
import type {SupabaseClient} from "@supabase/supabase-js";
import {googleConfig,unseal,refresh,monthBefore,ROOT_LABEL,folderName,SECTIONS,generateDriveIds,ensureArchiveFolder,getFolder,validateFolder,uploadReservedPdf,type FolderMap} from "./driveCierre";
import {agruparCostesPistas,crearJustificantePista,type Titular} from "./driveCierreInvoices";
import {generarInformesMensualesPdf,type EntradaInformesMensuales} from "./informesMensualesPdf";

type CostClass=Parameters<typeof agruparCostesPistas>[0][number];
type Classes=(EntradaInformesMensuales["clases"][number]&CostClass)[];
type Entry={nombre:string;seccion:typeof SECTIONS[number];bytes:Buffer;numero?:string};
type FilePlan={nombre:string;seccion:typeof SECTIONS[number];sha256:string;id:string;numero?:string};
type Plan={inicio_numero:number;archivos:FilePlan[];carpetas:FolderMap};
type Start={completo:boolean;detalle?:unknown;clases:Classes;bonos:EntradaInformesMensuales["bonos"];titular:Titular;siguiente_numero:number;plan:Plan|null;usuario_id:string;refresh_cifrado:string;carpetas:FolderMap};
const RPC="google_drive_cierre_job";
const digest=(bytes:Buffer)=>createHash("sha256").update(bytes).digest("hex");
export const hashCron=(secret:string)=>createHash("sha256").update(secret).digest("hex");
const shortAlias=(alias:string)=>{
  const n=alias.normalize("NFD").replace(/\p{Diacritic}/gu,"").trim().toUpperCase();
  if(/^IQL( SPORTS?)?$/.test(n))return "IQL";
  if(/^(L['’]?)?ALFA[ZS]( DEL PI)?$/.test(n))return "ALFAZ";
  if(/^(CAMPING )?CAP BLANC(H)?$/.test(n))return "CAP BLANCH";
  return alias.trim();
};
export async function makeMonthlyEntries(start:Pick<Start,"clases"|"bonos"|"titular">,mes:string,serial:number){
  // Never close paid costs based on uncompleted classes; prompt owner to finalize if any remain.
  if(start.clases.some(c=>c.estado==="programada"))throw new Error("Hay clases programadas sin finalizar en el mes cerrado.");
  const reports=await generarInformesMensualesPdf({mes,clases:start.clases,bonos:start.bonos});
  const costs=agruparCostesPistas(start.clases,mes).sort((a,b)=>shortAlias(a.proveedor.alias).localeCompare(shortAlias(b.proveedor.alias),"es"));
  if(costs.reduce((sum,c)=>sum+c.centimos,0)!==Math.round(reports.totales.gastosPista*100))throw new Error("El total de las pistas no coincide con el informe mensual.");
  const entries:Entry[]=costs.map((c,i)=>{
    const doc=crearJustificantePista({mes,serial:serial+i,titular:start.titular,proveedor:{...c.proveedor,alias:shortAlias(c.proveedor.alias)},centimos:c.centimos});
    return {nombre:doc.nombre,seccion:"FACTURAS PISTAS",bytes:doc.bytes,numero:doc.numero};
  });
  entries.push({nombre:reports.mensual.nombre,seccion:"INFORME MENSUAL",bytes:Buffer.from(reports.mensual.bytes)},
    {nombre:reports.iql.nombre,seccion:"LIQUIDACION MENSUAL IQL",bytes:Buffer.from(reports.iql.bytes)});
  if(new Set(entries.map(e=>e.nombre)).size!==entries.length)throw new Error("Hay nombres de archivos contables duplicados.");
  return {entries,totales:reports.totales};
}
export function archivePaths(mes:string){
 const year=ROOT_LABEL+"/"+mes.slice(0,4),month=year+"/"+folderName(mes);
 return [year,month,...SECTIONS.map(s=>month+"/"+s)];
}
export function checkPlan(plan:Plan,entries:Entry[]){
 if(plan.archivos.length!==entries.length||plan.archivos.some((p,i)=>{
   const e=entries[i];return p.nombre!==e.nombre||p.seccion!==e.seccion||p.numero!==e.numero||p.sha256!==digest(e.bytes);
 }))throw new Error("Los datos del mes han cambiado desde el primer intento. No se sobrescribe ningún documento.");
}
export async function runMonthlyClose(db:SupabaseClient,mes:string,cronHash?:string){
 if(!/^20\d\d-(0[1-9]|1[0-2])$/.test(mes)||mes>monthBefore())throw new Error("Solo se pueden cerrar meses vencidos.");
 const lease=randomUUID();
 const call=async<T>(operacion:string,payload?:unknown):Promise<T>=>{
   const {data,error}=await db.rpc(RPC,{operacion,periodo:mes+"-01",secreto_hash:cronHash??null,lease_id:lease,payload:payload??null});
   if(error)throw new Error(error.message);
   return data as T;
 };
 const start=await call<Start>("iniciar");
 if(start.completo)return {completo:true,reutilizado:true,detalle:start.detalle};
 try{
   const cfg=googleConfig(),grant=await refresh(cfg,unseal<string>(cfg,"refresh:"+start.usuario_id,start.refresh_cifrado)),access=grant.access_token;
   const map:FolderMap={...start.carpetas};
   if(!map[ROOT_LABEL])throw new Error("Contabilidad EP no está vinculada.");
   validateFolder(await getFolder(access,map[ROOT_LABEL]),ROOT_LABEL,map);
   const serial=start.plan?.inicio_numero??start.siguiente_numero;
   const {entries,totales}=await makeMonthlyEntries(start,mes,serial);
   const paths=archivePaths(mes);
   let plan=start.plan;
   if(!plan){
     const newPaths=paths.filter(path=>!map[path]);
     const ids=await generateDriveIds(access,newPaths.length+entries.length);
     const folders:FolderMap={};
     newPaths.forEach((path,i)=>folders[path]=ids[i]);
     plan={inicio_numero:serial,carpetas:folders,archivos:entries.map((e,i)=>({
       nombre:e.nombre,seccion:e.seccion,sha256:digest(e.bytes),id:ids[newPaths.length+i],...(e.numero?{numero:e.numero}:{})
     }))};
     plan=await call<Plan>("plan",plan);
   }
   checkPlan(plan,entries);
   // Existing months explicitly linked. Only the new monthly hierarchy may be created.
   for(const path of paths){
     const id=await ensureArchiveFolder(access,path,map,plan.carpetas[path],mes>="2026-12");
     map[path]=id;
     await call("carpetas",{[path]:id});
   }
   const folderPrefix=paths[1]+"/";
   const documentos=[];
   for(let i=0;i<entries.length;i++){
     const e=entries[i],p=plan.archivos[i];
     const result=await uploadReservedPdf(access,map[folderPrefix+e.seccion],e.nombre,e.bytes,p.id);
     documentos.push({nombre:e.nombre,numero:e.numero??null,id:result.id,sha256:p.sha256});
   }
   const detalle={mes,documentos,totales};
   await call("completar",detalle);
   return {completo:true,reutilizado:false,detalle};
 }catch(err){
   // Generic persisted diagnostic avoids leaking provider details or credentials.
   const msg=err instanceof Error?err.message:"No se pudo completar el cierre.";
   const safe=/^(Hay clases|El total|Hay nombres|Los datos|Contabilidad|Google no|No se pudo|Ya existe|Hay archivos|Faltan datos|La carpeta|Vincula|Drive no|No tenemos)/.test(msg)?msg:"No se pudo completar el cierre. Revisa conexión y datos.";
   await call("pendiente",{error:safe}).catch(()=>undefined);
   throw new Error(safe);
 }
}
