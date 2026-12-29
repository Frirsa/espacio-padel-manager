"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
import {supabase} from "../../../lib/supabase";

type FolderMap=Record<string,string>;
type PickerData={accessToken:string;developerKey:string;appId:string};
type PickerDoc={id:string;name:string};
type PickerEvent={action:string;docs?:PickerDoc[]};
type PickerView={setIncludeFolders:(v:boolean)=>PickerView;setSelectFolderEnabled:(v:boolean)=>PickerView;setMode:(mode:string)=>PickerView;setParent:(id:string)=>PickerView};
type PickerBuilder={addView:(v:PickerView)=>PickerBuilder;setOAuthToken:(v:string)=>PickerBuilder;setDeveloperKey:(v:string)=>PickerBuilder;setAppId:(v:string)=>PickerBuilder;setOrigin:(v:string)=>PickerBuilder;setCallback:(fn:(e:PickerEvent)=>void)=>PickerBuilder;build:()=>{setVisible:(v:boolean)=>void}};
type PickerApi={DocsView:new()=>PickerView;DocsViewMode:{LIST:string};PickerBuilder:new()=>PickerBuilder;Action:{PICKED:string;CANCEL:string}};
type GoogleWindow=Window&{gapi?:{load:(name:string,opts:{callback:()=>void;onerror:()=>void;timeout:number;ontimeout:()=>void})=>void};google?:{picker?:PickerApi}};
let pickerPromise:Promise<PickerApi>|undefined;
function loadPicker(){
  if(!pickerPromise)pickerPromise=new Promise<PickerApi>((resolve,reject)=>{
    const w=window as GoogleWindow;
    const fail=()=>{pickerPromise=undefined;reject(new Error("No se pudo cargar el selector oficial de Google."));};
    const init=()=>w.gapi?.load("picker",{callback:()=>w.google?.picker?resolve(w.google.picker):fail(),onerror:fail,timeout:12000,ontimeout:fail});
    if(w.google?.picker){resolve(w.google.picker);return;}
    if(w.gapi){init();return;}
    const script=document.createElement("script");script.src="https://apis.google.com/js/api.js";script.async=true;script.onload=init;script.onerror=fail;document.head.appendChild(script);
  });
  return pickerPromise;
}
const ROOT="CONTABILIDAD EP";
const SECTIONS=["FACTURAS PISTAS","INFORME MENSUAL","LIQUIDACION MENSUAL IQL"];
const YEARS=["2026"];
const initialPaths=[ROOT,...YEARS.map(y=>ROOT+"/"+y),...["10 OCTUBRE","11 NOVIEMBRE","12 DICIEMBRE"].flatMap(m=>{
  const p=ROOT+"/2026/"+m;return [p,...SECTIONS.map(s=>p+"/"+s)];
})];
async function driveCall<T>(input?:object):Promise<T>{
  const {data:{session}}=await supabase.auth.getSession();
  if(!session)throw new Error("Inicia sesión.");
  const res=await fetch("/api/drive",{method:input?"POST":"GET",headers:{Authorization:"Bearer "+session.access_token,...input?{"Content-Type":"application/json"}:{}},body:input?JSON.stringify(input):undefined,cache:"no-store"});
  const data=await res.json();
  if(!res.ok)throw new Error(data.error||"No se pudo conectar.");
  return data as T;
}
type Status={conectado:boolean;carpetas:FolderMap};
type CierreEstado={configurado:boolean;activo:boolean;siguiente_numero?:number;cierres:{mes:string;estado:string;detalle?:{error?:string;documentos?:{nombre:string;numero:string|null}[]}}[]};
async function cierreCall<T>(input?:object):Promise<T>{
  const {data:{session}}=await supabase.auth.getSession();
  if(!session)throw new Error("Inicia sesión.");
  const res=await fetch("/api/drive/cierre",{method:input?"POST":"GET",headers:{Authorization:"Bearer "+session.access_token,...input?{"Content-Type":"application/json"}:{}},body:input?JSON.stringify(input):undefined,cache:"no-store"});
  const data=await res.json();
  if(!res.ok)throw new Error(data.error||"No se pudo completar el cierre.");
  return data as T;
}
const mesAnterior=()=>{
 const parts=new Intl.DateTimeFormat("en-CA",{year:"numeric",month:"2-digit",timeZone:"Europe/Madrid"}).formatToParts(new Date());
 const y=Number(parts.find(p=>p.type==="year")!.value),m=Number(parts.find(p=>p.type==="month")!.value);
 return `${m===1?y-1:y}-${String(m===1?12:m-1).padStart(2,"0")}`;
};
export default function DriveCierrePage(){
  const [status,setStatus]=useState<Status>({conectado:false,carpetas:{}});
  const [busy,setBusy]=useState(true);
  const [message,setMessage]=useState("");
  const [closure,setClosure]=useState<CierreEstado>({configurado:false,activo:false,cierres:[]});
  const [selectedMes,setSelectedMes]=useState("2026-10");
  async function refreshClosure(){
    try{setClosure(await cierreCall<CierreEstado>());}catch{/* connection remains usable */}
  }
  async function toggleClosure(){
    if(!window.confirm(closure.activo?"¿Pausar el cierre automático? Tus archivos se conservarán.":"¿Activar el cierre automático del mes vencido el día 1?"))return;
    setBusy(true);setMessage("");
    try{await cierreCall({accion:closure.activo?"desactivar":"activar"});await refreshClosure();setMessage(closure.activo?"Cierre automático pausado.":"Cierre automático activado.");}
    catch(e){setMessage(e instanceof Error?e.message:"No se pudo cambiar el cierre automático.");}
    finally{setBusy(false);}
  }
  async function closeMonth(){
    setBusy(true);setMessage("");
    try{
      const data=await cierreCall<{completo:boolean;reutilizado:boolean}>({mes:selectedMes});
      setMessage(data.reutilizado?"El cierre ya estaba archivado. No se ha duplicado.":"Cierre archivado y verificado en Google Drive.");
      await refreshClosure();
    }catch(e){setMessage(e instanceof Error?e.message:"Cierre pendiente.");await refreshClosure();}
    finally{setBusy(false);}
  }
  useEffect(()=>{
    async function init(){
      try{
        const result=new URLSearchParams(location.search).get("resultado");
        if(result==="autorizado"){
          setStatus(await driveCall<Status>({accion:"finalizar"}));
          setMessage("Cuenta conectada con permiso limitado. Ahora elige Contabilidad EP.");
        }else{
          setStatus(await driveCall<Status>());
          if(result==="error")setMessage("No se completó la autorización. Puedes intentarlo de nuevo.");
        }
        if(result)history.replaceState(null,"",location.pathname);
        await refreshClosure();
      }catch(e){setMessage(e instanceof Error?e.message:"No se pudo consultar la conexión.");}
      finally{setBusy(false);}
    }
    void init();
  },[]);
  async function connect(){
    setBusy(true);setMessage("");
    try{const data=await driveCall<{url:string}>({accion:"iniciar"});window.location.assign(data.url);}
    catch(e){setMessage(e instanceof Error?e.message:"No se pudo conectar.");setBusy(false);}
  }
  async function disconnect(){
    if(!window.confirm("¿Desconectar Google Drive? Se revoca el acceso de Manager. Tus archivos no se eliminan."))return;
    setBusy(true);setMessage("");
    try{setStatus(await driveCall<Status>({accion:"desconectar"}));setMessage("Conexión desconectada. Tus archivos siguen en Drive.");}
    catch(e){setMessage(e instanceof Error?e.message:"No se pudo desconectar.");}
    finally{setBusy(false);}
  }
  async function choose(path:string){
    setBusy(true);setMessage("");
    try{
      const data=await driveCall<PickerData>({accion:"selector"});
      const api=await loadPicker();
      const view=new api.DocsView().setIncludeFolders(true).setSelectFolderEnabled(true).setMode(api.DocsViewMode.LIST);
      const parent=status.carpetas[path.split("/").slice(0,-1).join("/")];
      if(parent)view.setParent(parent);
      new api.PickerBuilder().addView(view).setOAuthToken(data.accessToken).setDeveloperKey(data.developerKey).setAppId(data.appId).setOrigin(location.origin).setCallback(async e=>{
        if(e.action===api.Action.CANCEL){setBusy(false);return;}
        if(e.action===api.Action.PICKED){
          try{
            const selected=e.docs?.[0];if(!selected)throw new Error("No se seleccionó una carpeta.");
            setStatus(await driveCall<Status>({accion:"vincular",path,id:selected.id}));
            setMessage("Carpeta vinculada: "+path);
          }catch(err){setMessage(err instanceof Error?err.message:"No se pudo vincular.");}
          finally{setBusy(false);}
        }
      }).build().setVisible(true);
    }catch(e){setMessage(e instanceof Error?e.message:"No se pudo cargar Google.");setBusy(false);}
  }
  async function testUpload(){
    setBusy(true);setMessage("");
    try{const result=await driveCall<{archivo:string;reused:boolean}>({accion:"probar"});setMessage((result.reused?"Ya estaba guardado y se ha verificado: ":"Guardado y verificado: ")+result.archivo);}
    catch(e){setMessage(e instanceof Error?e.message:"La prueba no pudo completarse.");}
    finally{setBusy(false);}
  }
  return <main className="min-h-screen bg-[#F6F8FA] px-3 py-5 sm:px-7 lg:px-9">
    <div className="mx-auto max-w-5xl">
      <Link href="/mi-cuenta" className="text-sm font-bold text-[#007E78]">← Volver a Mi cuenta</Link>
      <section className="mt-4 rounded-2xl bg-[#0F2742] p-5 text-white sm:p-7">
        <p className="text-xs font-bold uppercase tracking-widest text-[#4DD4CA]">Contabilidad</p>
        <h1 className="mt-1 text-3xl font-bold">Google Drive</h1>
        <p className="mt-2 text-sm text-white/75">Conecta únicamente las carpetas seleccionadas para archivar los informes de Espacio Pádel. No modifica Google Calendar.</p>
      </section>
      {message&&<p role="status" className="mt-4 break-words rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">{message}</p>}
      <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-xl font-bold text-[#0F2742]">1. Cuenta de Google</h2>
        <p className="mt-2 text-sm text-slate-600">{status.conectado?"Conectada con autorización limitada por archivo.":"Sin conexión. Google te pedirá autorización para los archivos que uses con Manager, no para toda la unidad."}</p>
        {status.conectado?<button disabled={busy} onClick={disconnect} className="mt-4 rounded-xl border border-slate-300 px-4 py-2 text-sm font-bold disabled:opacity-50">Desconectar</button>:<button disabled={busy} onClick={connect} className="mt-4 rounded-xl bg-[#00A79C] px-4 py-2 font-bold text-white disabled:opacity-50">Conectar Google Drive</button>}
        <p className="mt-3 text-xs text-slate-500"><Link href="/drive/privacidad" className="underline">Privacidad de Drive</Link> · <Link href="/drive/condiciones" className="underline">Condiciones de uso</Link></p>
      </section>
      {status.conectado&&<section className="mt-4 rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-xl font-bold text-[#0F2742]">2. Carpetas contables</h2>
        <p className="mt-2 text-sm text-slate-600">Elige primero ESPACIO PADEL → CONTABILIDAD EP. Después las carpetas que ya existen, en orden. Google no da acceso automático a todas las subcarpetas existentes. No crearemos carpetas duplicadas.</p>
        <div className="mt-4 divide-y divide-slate-100">{initialPaths.map(path=>{
          const parts=path.split("/");const parent=parts.slice(0,-1).join("/");const linked=!!status.carpetas[path];
          return <div key={path} className="flex items-center justify-between gap-2 py-2" style={{paddingLeft:(parts.length-1)*12}}>
            <span className="min-w-0 text-sm font-semibold text-slate-700">{parts.at(-1)}{linked&&<span className="ml-2 text-xs text-emerald-700">✓ Vinculada</span>}</span>
            {!linked&&<button disabled={busy||!!parent&&!status.carpetas[parent]} onClick={()=>choose(path)} className="shrink-0 rounded-lg border border-[#00A79C] px-3 py-1.5 text-xs font-bold text-[#007E78] disabled:opacity-40">Elegir</button>}
          </div>;
        })}</div>
        <p className="mt-3 text-xs text-slate-500">Si diciembre aún no existe, no selecciones ninguna carpeta de diciembre; no se necesita para probar la conexión.</p>
        <button disabled={busy||!status.carpetas[ROOT]} onClick={testUpload} className="mt-5 rounded-xl bg-[#00A79C] px-4 py-2 font-bold text-white disabled:opacity-50">Probar archivado sin datos personales</button>
        <p className="mt-2 text-xs text-slate-500">Crea un PDF de prueba sin contenido contable. Repetir la prueba no duplica el fichero.</p>
      </section>}
      <section className="mt-4 rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="text-xl font-bold text-[#0F2742]">3. Cierre mensual</h2>
        <p className="mt-2 text-sm text-slate-600"><strong>Cierre automático: </strong>{closure.activo?"Activado. Día 1, mes vencido. Los intentos incompletos se vuelven a comprobar.":"Pendiente de activación."}</p>
        <p className="mt-2 text-sm text-slate-600">Guarda la liquidación completa IQL, el informe mensual completo y un resumen interno de alquiler por ubicación. No cambia clases, cobros ni estados. Los resúmenes no sustituyen las facturas originales de los proveedores.</p>
        {closure.configurado&&status.conectado&&<div className="mt-4 flex flex-wrap items-end gap-3">
          <label className="text-sm font-bold text-slate-700">Mes vencido<input type="month" min="2026-10" max={mesAnterior()} value={selectedMes} onChange={e=>setSelectedMes(e.target.value)} className="mt-1 block rounded-lg border border-slate-300 px-3 py-2" /></label>
          <button disabled={busy||!selectedMes||selectedMes>mesAnterior()} onClick={closeMonth} className="rounded-xl bg-[#00A79C] px-4 py-2 font-bold text-white disabled:opacity-50">Archivar mes seleccionado</button>
        </div>}
        {closure.configurado&&status.conectado&&<button disabled={busy||(!closure.activo&&!["2026-10","2026-11"].every(m=>closure.cierres.some(c=>c.mes===m&&c.estado==="completo")))} onClick={toggleClosure} className="mt-4 rounded-lg border border-[#00A79C] px-4 py-2 text-sm font-bold text-[#007E78] disabled:opacity-40">{closure.activo?"Pausar cierre automático":"Activar cierre automático"}</button>}
        {closure.cierres.length>0&&<div className="mt-4 divide-y divide-slate-100">{closure.cierres.map(c=><div key={c.mes} className="py-2 text-sm"><strong>{c.mes}</strong> · {c.estado==="completo"?"✓ Archivado y verificado":c.estado==="preparando"?"En curso":"Pendiente de revisión"}
          {c.detalle?.error&&<p className="text-amber-800">{c.detalle.error}</p>}
          {c.detalle?.documentos&&<p className="text-slate-600">{c.detalle.documentos.length} PDF archivados</p>}
        </div>)}</div>}
      </section>
    </div>
  </main>;
}
