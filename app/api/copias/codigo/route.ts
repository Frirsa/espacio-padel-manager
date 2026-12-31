import {readFile} from "node:fs/promises";
import path from "node:path";
import {NextRequest,NextResponse} from "next/server";
import {serverUser} from "../../../../lib/driveCierreDb";

export const runtime="nodejs";
export const dynamic="force-dynamic";
const headers={"Cache-Control":"private, no-store, max-age=0","Vary":"Authorization","X-Content-Type-Options":"nosniff"};
export async function GET(req:NextRequest){
 try{
  const ctx=await serverUser(req);
  if(!ctx)return NextResponse.json({error:"Inicia sesión."},{status:401,headers});
  const {data,error}=await ctx.db.rpc("copia_integral_autorizada");
  if(error||data!==true)return NextResponse.json({error:"Copia no autorizada."},{status:403,headers});
  const bytes=await readFile(path.join(process.cwd(),".copia-integral","codigo.zip"));
  return new NextResponse(new Uint8Array(bytes),{headers:{...headers,"Content-Type":"application/zip","Content-Disposition":"attachment; filename=codigo-produccion.zip"}});
 }catch{
  return NextResponse.json({error:"No se pudo obtener el código de esta versión."},{status:503,headers});
 }
}
