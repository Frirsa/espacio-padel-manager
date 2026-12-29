import jsPDF from "jspdf";
import {createHash} from "node:crypto";
import {gastoPistaClase,esClaseConMovimiento} from "./economia";
import {MONTHS} from "./driveCierre";

export type Titular={name:string;street:string;city:string;province:string;phone:string;nif:string};
export type Proveedor={id:string;alias:string;name:string;address:string;nif:string};
export type CostePista={proveedor:Proveedor;centimos:number};
export function separarIva(centimos:number){
 if(!Number.isSafeInteger(centimos)||centimos<0)throw new Error("Importe de pista no válido.");
 const base=Math.round(centimos*100/121);
 return {base,iva:centimos-base,total:centimos};
}
type CorteClase=Parameters<typeof gastoPistaClase>[0]&{estado:string;fecha:string;ubicacion_id?:string|null;ubicaciones?:{nombre?:string|null;razon_social?:string|null;direccion_fiscal?:string|null;nif_fiscal?:string|null}|null};
export function agruparCostesPistas(clases:CorteClase[],mes:string):CostePista[]{
 const totals=new Map<string,CostePista>();
 for(const c of clases){
   if(!c.fecha.startsWith(mes+"-")||!esClaseConMovimiento(c))continue;
   const amount=gastoPistaClase(c);if(amount<=0)continue;
   if(!c.ubicacion_id||!c.ubicaciones?.nombre||!c.ubicaciones.razon_social||!c.ubicaciones.direccion_fiscal||!c.ubicaciones.nif_fiscal)throw new Error("Faltan datos fiscales de una ubicación con coste pagado.");
   const p={id:c.ubicacion_id,alias:c.ubicaciones.nombre,name:c.ubicaciones.razon_social,address:c.ubicaciones.direccion_fiscal,nif:c.ubicaciones.nif_fiscal};
   const row=totals.get(p.id)||{proveedor:p,centimos:0};row.centimos+=Math.round(amount*100);totals.set(p.id,row);
 }
 return [...totals.values()].sort((a,b)=>a.proveedor.alias.localeCompare(b.proveedor.alias,"es"));
}
const cash=(c:number)=>(c/100).toLocaleString("es-ES",{minimumFractionDigits:2,maximumFractionDigits:2,useGrouping:true});
const str=(v:string)=>(v||"").trim();
export function nombreJustificante(mes:string,alias:string){
 const [year,m]=mes.split("-");const month=MONTHS[Number(m)-1];
 if(!/^20\d\d-(0[1-9]|1[0-2])$/.test(mes)||!month)throw new Error("Mes no válido.");
 const safe=str(alias).replace(/[\\/:*?"<>|\x00-\x1f]/g," ").replace(/\s+/g," ");
 if(!safe)throw new Error("Nombre de ubicación no válido.");
 return `Facturas pistas ${month[0]+month.slice(1).toLowerCase()} ${year} ${safe}.pdf`;
}
export function crearJustificantePista({mes,serial,titular,proveedor,centimos}:{mes:string;serial:number;titular:Titular;proveedor:Proveedor;centimos:number}){
 if(Object.values(titular).some(v=>!str(v))||!str(proveedor.name)||!str(proveedor.address)||!str(proveedor.nif))throw new Error("Faltan datos fiscales.");
 if(!Number.isSafeInteger(serial)||serial<1||serial>99999)throw new Error("Número FR no válido.");
 const filename=nombreJustificante(mes,proveedor.alias),[year,m]=mes.split("-").map(Number),end=new Date(Date.UTC(year,m,0)).getUTCDate();
 const {base,iva,total}=separarIva(centimos);
 const doc=new jsPDF({orientation:"portrait",unit:"pt",format:"a4",compress:true});
 doc.setProperties({title:filename.slice(0,-4),author:"Espacio Pádel Academy"});
 doc.setCreationDate(new Date(Date.UTC(year,m-1,end,12)));
 doc.setFileId(createHash("sha256").update(JSON.stringify({mes,serial,titular,proveedor,centimos})).digest("hex").slice(0,32).toUpperCase());
 const S=doc.internal.pageSize.getWidth()/800;
 const gray="#EEEEEE",grayEdge="#A9A9A9",blue="#D1E6FA",blueEdge="#9CAEC0",grid="#C4DCFA",yellow="#FFFDE2",totalBlue="#A6D0FA";
 function roman(text:string,x:number,y:number,size=11,bold=false,align:"left"|"right"|"center"="left",maxWidth?:number){
  doc.setFont("helvetica",bold?"bold":"normal");doc.setFontSize(size*S);doc.setTextColor("#000000");
  if(maxWidth){while(doc.getTextWidth(text)>maxWidth*S&&size>7){size-=0.2;doc.setFontSize(size*S);}
  if(doc.getTextWidth(text)>maxWidth*S)throw new Error("Los datos fiscales no caben en la plantilla.");}
  doc.text(text,x*S,y*S,{align});
 }
 function rect(x:number,y:number,w:number,h:number,fill:string,stroke:string){doc.setFillColor(fill);doc.setDrawColor(stroke);doc.setLineWidth(0.8*S);doc.rect(x*S,y*S,w*S,h*S,"FD");}
 function line(x1:number,y1:number,x2:number,y2:number,color:string){doc.setDrawColor(color);doc.setLineWidth(0.8*S);doc.line(x1*S,y1*S,x2*S,y2*S);}
 function rows(edges:number[],top:number,bottom:number,color:string,border:string){rect(edges[0],top,edges.at(-1)!-edges[0],bottom-top,color,border);for(const x of edges.slice(1,-1))line(x,top,x,bottom,border);}
 function label(text:string,left:number,right:number,y:number,size=9.4){roman(text,(left+right)/2,y,size,true,"center",right-left-5);}
 rect(19,25,335,168,gray,grayEdge);
 roman(titular.name,45,55,11.6,true,"left",295);roman(titular.street,45,79,11.3,false,"left",295);roman(titular.city,45,93,11.3,false,"left",295);roman(titular.province,45,119,11.3);roman(titular.phone,45,146,11.3);roman("CIF: "+titular.nif,45,173,11.3);
 roman(proveedor.name,408,129,11.4,true,"left",355);
 const addr=proveedor.address.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
 if(addr.length>7)throw new Error("El domicilio fiscal excede el espacio de la plantilla.");
 const ys=addr.length<=3?[153,167,194]:addr.map((_,i)=>153+i*14);
 addr.forEach((v,i)=>roman(v,408,ys[i],11.3,false,"left",355));
 roman("CIF: "+proveedor.nif,408,Math.max(220,ys[addr.length-1]+24),11.3);
 let edges=[19,122,202,267,354];
 rows(edges,204,273,yellow,grid);
 const names=["DOCUMENTO","NÚMERO","PÁGINA","FECHA"],vals=["Factura recibida",`FR${String(serial).padStart(5,"0")}`,"",`${String(end).padStart(2,"0")}/${String(m).padStart(2,"0")}/${year}`];
 for(let i=0;i<names.length;i++){const a=edges[i],b=edges[i+1];roman(names[i],a+15,230,9.3,true,"left",b-a-20);roman(vals[i],i===0?a+15:(a+b)/2,254,10,false,i===0?"left":"center",b-a-(i===0?20:8));}
 rect(19,284,747,42,blue,blueEdge);line(130,284,130,326,blueEdge);roman("FORMA DE PAGO",146,303,9.5,true);roman("Contado",146,318,10);
 edges=[19,114,354,442,534,621,679,766];rows(edges,334,361,blue,blueEdge);
 ["ARTÍCULO","DESCRIPCIÓN","CANTIDAD","PRECIO UD.","SUBTOTAL","DTO.","TOTAL"].forEach((v,i)=>label(v,edges[i],edges[i+1],352));
 rows(edges,368,757,gray,grid);
 roman(`ALQUILER PISTAS ${MONTHS[m-1]} ${year}`,125,398,10.1,false,"left",220);
 roman("1,00",432,398,10.1,false,"right");roman(cash(base),523,398,10.1,false,"right");roman(cash(base),610,398,10.1,false,"right");
 edges=[19,69,149,241,335,427,519,606,690,766];rows(edges,768,856,yellow,grid);line(19,787,766,787,grid);
 ["TIPO","IMPORTE","DESCUENTO","PRONTO PAGO","PORTES","FINANCIACIÓN","BASE","I.V.A.","R.E."].forEach((v,i)=>label(v,edges[i],edges[i+1],783,9.3));
 roman(cash(base),137,802,9.3,false,"right");roman(cash(base),594,802,9.3,false,"right");roman(cash(iva),678,802,9.3,false,"right");
 rect(519,856,247,24,totalBlue,grid);roman("TOTAL:",530,872,11.3,true);roman(cash(total),754,872,11.3,true,"right");
 roman("OBSERVACIONES:",31,905,9.3,true);
 rect(19,943,747,104,gray,"#D0D0D0");
 roman("Resumen interno de pagos. No sustituye la factura emitida por el proveedor.",31,967,10,false,"left",710);
 return {nombre:filename,bytes:Buffer.from(doc.output("arraybuffer")),base,iva,total,numero:vals[1],fecha:vals[3]};
}
