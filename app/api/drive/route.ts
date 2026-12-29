import { NextRequest,NextResponse } from "next/server";
import { googleConfig,createOAuthState,authorizationUrl,seal,unseal,STATE_COOKIE,PENDING_COOKIE,validateFolder,getFolder,refresh,revoke,uploadPdf,ROOT_LABEL,DRIVE_ORIGIN,type FolderMap } from "../../../lib/driveCierre";
import { serverUser,getConnection,TABLE } from "../../../lib/driveCierreDb";
import jsPDF from "jspdf";
export const runtime="nodejs";
export const dynamic="force-dynamic";
const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer"}});
const cookieOptions={httpOnly:true,secure:true,sameSite:"lax" as const,path:"/api/drive"};
export async function GET(req:NextRequest) {
  try {
    const ctx=await serverUser(req);
    if(!ctx)return json({error:"Inicia sesión."},401);
    googleConfig();
    const row=await getConnection(ctx);
    return json({conectado:!!row,carpetas:row?.carpetas||{}});
  }catch { return json({error:"La configuración de Drive aún no está disponible."},503); }
}
export async function POST(req:NextRequest) {
  // All mutations require the authenticated Manager token. No cookie-only API.
  if(req.headers.get("origin")!==DRIVE_ORIGIN)return json({error:"Origen no autorizado."},403);
  const ctx=await serverUser(req);
  if(!ctx)return json({error:"Inicia sesión."},401);
  try {
    const config=googleConfig();
    const input=await req.json() as {accion?:string;path?:string;id?:string};
    const row=await getConnection(ctx);
    if(input.accion==="iniciar") {
      if(row)throw new Error("Ya existe una conexión. Desconéctala primero si quieres cambiar de cuenta.");
      const state=createOAuthState(ctx.user.id);
      const res=json({url:authorizationUrl(config,state)});
      res.cookies.set(STATE_COOKIE,seal(config,"state",state),{...cookieOptions,maxAge:600});
      return res;
    }
    if(input.accion==="finalizar") {
      if(row)throw new Error("Ya existe una conexión.");
      const value=req.cookies.get(PENDING_COOKIE)?.value;
      if(!value)throw new Error("No hay una autorización pendiente. Vuelve a conectar.");
      const pending=unseal<{userid:string;token:string;expires:number}>(config,"pending",value);
      if(pending.userid!==ctx.user.id||pending.expires<Date.now())throw new Error("La autorización ha caducado o pertenece a otro usuario.");
      const {error}=await ctx.db.from(TABLE).insert({usuario_id:ctx.user.id,refresh_cifrado:seal(config,"refresh:"+ctx.user.id,pending.token),carpetas:{}});
      if(error)throw new Error("No se pudo guardar la conexión.");
      const res=json({conectado:true,carpetas:{}});
      res.cookies.set(PENDING_COOKIE,"",{...cookieOptions,maxAge:0});return res;
    }
    if(!row)throw new Error("Primero conecta Google Drive.");
    const token=unseal<string>(config,"refresh:"+ctx.user.id,row.refresh_cifrado);
    if(input.accion==="desconectar") {
      await revoke(token);
      const {error}=await ctx.db.from(TABLE).delete().eq("usuario_id",ctx.user.id);
      if(error)throw new Error("No se pudo eliminar la configuración local.");
      return json({conectado:false,carpetas:{}});
    }
    const grant=await refresh(config,token);
    if(input.accion==="selector")return json({accessToken:grant.access_token,developerKey:config.pickerKey,appId:config.projectNumber});
    if(input.accion==="vincular") {
      if(typeof input.path!=="string"||typeof input.id!=="string")throw new Error("Selecciona la carpeta.");
      const folder=await getFolder(grant.access_token,input.id);
      validateFolder(folder,input.path,row.carpetas);
      const next:FolderMap={...row.carpetas,[input.path]:folder.id};
      const {error}=await ctx.db.from(TABLE).update({carpetas:next,actualizado_en:new Date().toISOString()}).eq("usuario_id",ctx.user.id);
      if(error)throw new Error("No se pudo guardar la carpeta.");
      return json({conectado:true,carpetas:next});
    }
    if(input.accion==="probar") {
      const id=row.carpetas[ROOT_LABEL];
      if(!id)throw new Error("Selecciona Contabilidad EP antes de probar.");
      validateFolder(await getFolder(grant.access_token,id),ROOT_LABEL,row.carpetas);
      const doc=new jsPDF();
      doc.setCreationDate(new Date("2026-01-01T00:00:00Z"));doc.setFileId("00000000000000000000000000000001");
      doc.setFontSize(20);doc.text("Espacio Padel Manager",20,25);doc.setFontSize(12);doc.text("Prueba de archivado. No contiene datos contables.",20,40);
      const result=await uploadPdf(grant.access_token,id,"Prueba de conexion Espacio Padel Manager.pdf",Buffer.from(doc.output("arraybuffer")));
      return json({archivo:"Prueba de conexion Espacio Padel Manager.pdf",reused:result.reused});
    }
    return json({error:"Acción no válida."},400);
  }catch(e) {
    // All deliberate errors have safe messages; never echo provider errors or tokens.
    const msg=e instanceof Error?e.message:"No se pudo completar la conexión.";
    const safe=/^(Conexión de Drive|Configuración de Drive|Ya existe|No hay una|La autorización|No se pudo|Primero conecta|Selecciona |Google no|No tenemos|Elige |Ruta de|Año no|Mes no|Carpeta de|El nombre|La carpeta|Identificador|Demasiadas|Drive no)/.test(msg);
    return json({error:safe?msg:"No se pudo completar la conexión. Revisa los permisos."},400);
  }
}
