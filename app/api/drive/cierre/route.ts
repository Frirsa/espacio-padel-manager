import {NextRequest,NextResponse} from "next/server";
import {serverUser} from "../../../../lib/driveCierreDb";
import {DRIVE_ORIGIN} from "../../../../lib/driveCierre";
import {runMonthlyClose,hashCron} from "../../../../lib/driveCierreJob";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
export async function GET(req:NextRequest){
 const ctx=await serverUser(req);
 if(!ctx)return json({error:"Inicia sesión."},401);
 const {data,error}=await ctx.db.rpc("google_drive_cierre_job",{operacion:"estado",periodo:null});
 if(error)return json({configurado:false,activo:false,cierres:[]});
 return json({configurado:true,...data});
}
export async function POST(req:NextRequest){
 if(req.headers.get("origin")!==DRIVE_ORIGIN)return json({error:"Origen no autorizado."},403);
 const ctx=await serverUser(req);
 if(!ctx)return json({error:"Inicia sesión."},401);
 try{
  const {mes,accion}=await req.json();
  if(accion==="activar"||accion==="desactivar"){
   const secret=process.env.CRON_SECRET;
   if(accion==="activar"&&(!secret||secret.length<32))return json({error:"La clave segura del programador aún no está configurada."},409);
   const {data,error}=await ctx.db.rpc("google_drive_cierre_job",{operacion:accion,periodo:null,secreto_hash:accion==="activar"?hashCron(secret!):null});
   if(error)return json({error:"Completa y verifica primero octubre y noviembre."},409);
   return json(data);
  }
  if(typeof mes!=="string")return json({error:"Mes no válido."},400);
  const result=await runMonthlyClose(ctx.db,mes);
  return json(result);
 }catch(e){
  const msg=e instanceof Error?e.message:"Cierre pendiente.";
  const safe=/^(Hay clases|El total|Hay nombres|Los datos|Contabilidad|Google no|No se pudo|Ya existe|Hay archivos|Faltan datos|La carpeta|Vincula|Drive no|No tenemos|Solo se pueden cerrar|Hay un mes anterior|Cierre en curso|Cierre no configurado|Google Drive no conectado|Periodo fuera)/.test(msg)?msg:"No se pudo completar el cierre. Revisa conexión y datos.";
  return json({error:safe},409);
 }
}
