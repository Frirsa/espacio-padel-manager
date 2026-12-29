const test=require("node:test");
const assert=require("node:assert/strict");
const fs=require("node:fs");
const ts=require("typescript");
function load(path,resolve=require){
 const mod={exports:{}};
 new Function("module","exports","require",ts.transpileModule(fs.readFileSync(path,"utf8"),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText)(mod,mod.exports,resolve);
 return mod.exports;
}
const economics=load("lib/economia.ts");
const drive=load("lib/driveCierre.ts");
const h=load("lib/driveCierreInvoices.ts",name=>name==="./economia"?economics:name==="./driveCierre"?drive:require(name));
test("importes reproducen el modelo IVA incluido, con centimos exactos",()=>{
 assert.deepEqual(h.separarIva(4800),{base:3967,iva:833,total:4800});
 assert.deepEqual(h.separarIva(8000),{base:6612,iva:1388,total:8000});
 assert.deepEqual(h.separarIva(13600),{base:11240,iva:2360,total:13600});
 assert.throws(()=>h.separarIva(-1));
});
test("solo reservas pagadas; incluye cancelación con coste y excluye programadas",()=>{
 const u={nombre:"ALFAZ",razon_social:"Club Ejemplo",direccion_fiscal:"Calle 1\n03500 Alicante",nif_fiscal:"X1234567X"};
 const rows=[{fecha:"2026-10-28",tipo:"propia",estado:"cancelada",facturable:false,coste_pista:8,coste_pista_cancelacion:8,ubicacion_id:"alfaz",ubicaciones:u},
 {fecha:"2026-10-28",estado:"realizada",tipo:"propia",coste_pista:8,ubicacion_id:"alfaz",ubicaciones:u},
 {fecha:"2026-10-29",estado:"programada",tipo:"propia",coste_pista:8,ubicacion_id:"alfaz",ubicaciones:u},
 {fecha:"2026-11-01",estado:"realizada",tipo:"propia",coste_pista:8,ubicacion_id:"alfaz",ubicaciones:u}];
 assert.equal(h.agruparCostesPistas(rows,"2026-10")[0].centimos,1600);
 assert.throws(()=>h.agruparCostesPistas([{...rows[1],ubicaciones:{nombre:"ALFAZ"}}],"2026-10"),/datos fiscales/);
});
test("documento interno genera PDF estable, serie y fecha fin de mes",()=>{
 const input={mes:"2027-02",serial:597,centimos:4800,titular:{name:"Titular de ejemplo",street:"Calle 1",city:"03500 Ciudad",province:"Alicante",phone:"000000000",nif:"X0000000X"},proveedor:{id:"fake",alias:"ALFAZ",name:"Pistas de ejemplo",address:"Calle 2\n03500 Ciudad\nAlicante",nif:"X1111111X"}};
 const pdf=h.crearJustificantePista(input);
 assert.equal(pdf.numero,"FR00597");assert.equal(pdf.fecha,"28/02/2027");assert.equal(pdf.nombre,"Facturas pistas Febrero 2027 ALFAZ.pdf");assert.equal(pdf.base,3967);assert.equal(pdf.iva,833);
 assert.equal(pdf.bytes.subarray(0,4).toString(),"%PDF");
 assert.deepEqual(pdf.bytes,h.crearJustificantePista(input).bytes);
});
