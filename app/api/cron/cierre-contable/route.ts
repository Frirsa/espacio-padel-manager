import {NextRequest,NextResponse} from "next/server";
import {createHash,timingSafeEqual} from "node:crypto";
import {createClient} from "@supabase/supabase-js";
import {hashCron,runMonthlyClose} from "../../../../lib/driveCierreJob";
import {monthBefore} from "../../../../lib/driveCierre";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export const maxDuration=120;
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store"}});
const hash=(v:string)=>createHash("sha256").update(v).digest();
export async function GET(req:NextRequest){
 const secret=process.env.CRON_SECRET;
 if(!secret||secret.length<32||!timingSafeEqual(hash(req.headers.get("authorization")||""),hash("Bearer "+secret)))return json({error:"No autorizado."},401);
 const url=process.env.NEXT_PUBLIC_SUPABASE_URL,api=process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY||process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
 if(!url||!api)return json({error:"Configuración no disponible."},503);
 const db=createClient(url,api,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
 const mes=monthBefore();
 try{
  await runMonthlyClose(db,mes,hashCron(secret));
  // Do not return accounting or student data from the scheduler endpoint.
  return json({ok:true,mes});
 }catch {return json({ok:false,mes,error:"Cierre pendiente; consulta Manager."},409);}
}
