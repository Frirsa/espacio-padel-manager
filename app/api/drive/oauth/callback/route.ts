import { NextRequest,NextResponse } from "next/server";
import { DRIVE_ORIGIN,STATE_COOKIE,PENDING_COOKIE,googleConfig,unseal,seal,verifyState,exchangeCode,type OAuthState } from "../../../../../lib/driveCierre";
export const runtime="nodejs";
export const dynamic="force-dynamic";
export async function GET(req:NextRequest) {
  const redirect=(ok:boolean)=>NextResponse.redirect(DRIVE_ORIGIN+"/mi-cuenta/drive?resultado="+(ok?"autorizado":"error"),303);
  try {
    const config=googleConfig(),cookie=req.cookies.get(STATE_COOKIE)?.value,code=req.nextUrl.searchParams.get("code");
    if(!cookie||!code||req.nextUrl.searchParams.has("error"))throw new Error("No autorizado");
    const state=unseal<OAuthState>(config,"state",cookie);
    if(!verifyState(state,req.nextUrl.searchParams.get("state")))throw new Error("Estado incorrecto");
    const token=await exchangeCode(config,code,state.verifier);
    const res=redirect(true);
    res.headers.set("Cache-Control","no-store"); res.headers.set("Referrer-Policy","no-referrer");
    res.cookies.set(STATE_COOKIE,"",{httpOnly:true,secure:true,sameSite:"lax",path:"/api/drive",maxAge:0});
    res.cookies.set(PENDING_COOKIE,seal(config,"pending",{userid:state.userid,token,expires:Date.now()+5*60_000}),{httpOnly:true,secure:true,sameSite:"lax",path:"/api/drive",maxAge:300});
    return res;
  } catch {
    const res=redirect(false);
    res.headers.set("Cache-Control","no-store");res.headers.set("Referrer-Policy","no-referrer");
    for(const c of [STATE_COOKIE,PENDING_COOKIE])res.cookies.set(c,"",{httpOnly:true,secure:true,sameSite:"lax",path:"/api/drive",maxAge:0});
    return res;
  }
}
