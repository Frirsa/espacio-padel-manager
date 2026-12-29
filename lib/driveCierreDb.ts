import { createClient } from "@supabase/supabase-js";
import type { NextRequest } from "next/server";
import type { FolderMap } from "./driveCierre";
export const TABLE="google_drive_cierre_conexiones";
export type DriveRow={usuario_id:string;refresh_cifrado:string;carpetas:FolderMap};
export async function serverUser(request:NextRequest) {
  const header=request.headers.get("authorization")||"";
  if(!header.startsWith("Bearer "))return null;
  const token=header.slice(7);
  const url=process.env.NEXT_PUBLIC_SUPABASE_URL,api=process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY||process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if(!url||!api)return null;
  const db=createClient(url,api,{global:{headers:{Authorization:header}},auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const {data,error}=await db.auth.getUser(token);
  if(error||!data.user||data.user.is_anonymous)return null;
  return {db,user:data.user};
}
export async function getConnection(ctx:NonNullable<Awaited<ReturnType<typeof serverUser>>>) {
  const {data,error}=await ctx.db.from(TABLE).select("usuario_id,refresh_cifrado,carpetas").eq("usuario_id",ctx.user.id).maybeSingle();
  if(error)throw new Error("No se pudo consultar la configuración de Drive.");
  return data as DriveRow|null;
}
