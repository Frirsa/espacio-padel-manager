const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

function cargar(ruta, dependencias = {}) {
  const exports = {};
  const code = ts.transpileModule(fs.readFileSync(ruta, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(code, { exports, process, Uint8Array, require: (nombre) => {
    if (Object.hasOwn(dependencias, nombre)) return dependencias[nombre];
    return require(nombre);
  } });
  return exports;
}
const economia = cargar('lib/economia.ts');
const utils = cargar('components/informes/utils.ts');
const iql = cargar('components/informes/generarPdfIQL.ts', { '../../lib/economia': economia, './utils': utils });
const mensual = cargar('components/informes/generarPdfEconomico.ts', { '../../lib/economia': economia, './utils': utils });
const { calcularDatosInformesMensuales, generarInformesMensualesPdf } = cargar('lib/informesMensualesPdf.ts', {
  '../components/informes/generarPdfIQL': iql,
  '../components/informes/generarPdfEconomico': mensual,
  './economia': economia,
});
const club = { nombre: 'IQL prueba', tipo: 'club', es_club_referencia: true };
const otra = { nombre: 'Alfaz prueba', tipo: 'club', es_club_referencia: false };
let n = 0;
const clase = extra => ({
  id: String(++n), fecha: '2026-10-10', hora_inicio: '10:00:00', duracion_minutos: 60,
  tipo: 'propia', estado: 'realizada', facturable: false, importe_club: 0, coste_pista: 0, ubicaciones: club,
  clase_alumnos: [], modo_cobro: 'total', importe_total: 0, ...extra
});
const datos = {
  mes: '2026-10',
  clases: [
    clase({ tipo:'club', importe_club: 315, importe_total: 999 }),
    clase({ coste_pista: 324, importe_total: 2500 }),
    clase({ ubicaciones: otra, estado:'cancelada', coste_pista:99, coste_pista_cancelacion: 80 }),
    clase({ ubicaciones: {nombre:'Cap prueba',tipo:'club'}, coste_pista:20, coste_monitor:205, importe_total:654 }),
    clase({ estado:'programada', coste_pista: 12, importe_total:600 }),
    clase({ fecha:'2026-11-10', importe_total: 990 }),
  ],
  bonos: [],
};
test('Reproduce los totales de octubre, incluye cancelación con coste y excluye programadas y otros meses', () => {
  const r = calcularDatosInformesMensuales(datos);
  assert.equal(r.totales.totalClub,315);
  assert.equal(r.totales.totalAlquiler,324);
  assert.equal(r.totales.saldoIQL,-9);
  assert.equal(r.totales.gastosPista,424);
  assert.equal(r.totales.gastosMonitor,205);
  assert.equal(r.totales.totalIngresos,3469);
  assert.equal(r.totales.totalGastos,629);
  assert.equal(r.totales.resultado,2840);
  assert.equal(r.mensual.clases.length,4);
  assert.equal(r.iql.clasesPropiasIQL.length,1);
});
test('Reproduce los totales de noviembre, coste de pista cancelada y recálculo de bono', () => {
  const r=calcularDatosInformesMensuales({
    mes:'2026-11',
    clases:[
      clase({fecha:'2026-11-12',tipo:'club',importe_club:555}),
      clase({fecha:'2026-11-12',coste_pista:309,importe_total:2500}),
      clase({fecha:'2026-11-12',ubicaciones:otra,estado:'cancelada',coste_pista:8,coste_pista_cancelacion:6}),
      clase({fecha:'2026-11-12',ubicaciones:otra,coste_pista:130,importe_total:988}),
      clase({fecha:'2026-11-12',ubicaciones:{nombre:'Cap prueba',tipo:'club'},coste_pista:20,modo_cobro:'por_alumno',clase_alumnos:[{alumno_id:'s1',importe:1,usa_bono:true,bono_id:'b1',alumnos:{nombre:'Alumno de prueba',apellidos:null}}]}),
    ],
    bonos:[{id:'b1',importe_pagado:200,numero_clases:5}],
  });
  assert.equal(r.totales.totalClub,555);
  assert.equal(r.totales.totalAlquiler,309);
  assert.equal(r.totales.saldoIQL,246);
  assert.equal(r.totales.gastosPista,465);
  assert.equal(r.totales.totalIngresos,4083);
  assert.equal(r.totales.totalGastos,465);
  assert.equal(r.totales.resultado,3618);
});
test('El servidor devuelve ambos PDF completos con nombre original y sin API de navegador', async () => {
  const res = await generarInformesMensualesPdf(datos);
  const repetido = await generarInformesMensualesPdf(datos);
  assert.deepEqual(Buffer.from(res.iql.bytes),Buffer.from(repetido.iql.bytes));
  assert.deepEqual(Buffer.from(res.mensual.bytes),Buffer.from(repetido.mensual.bytes));
  assert.equal(res.iql.nombre, 'Liquidacion_IQL_2026-10.pdf');
  assert.equal(res.mensual.nombre, 'Informe_Mensual_Completo_2026-10.pdf');
  for (const pdf of [res.iql,res.mensual]) {
    const bytes=Buffer.from(pdf.bytes);
    assert.ok(bytes.subarray(0,5).toString()==='%PDF-');
    assert.ok(bytes.length>10000);
    assert.ok(bytes.length<1000000); // evita imágenes descomprimidas de 18MB
    assert.match(bytes.toString('latin1').slice(-20),/%%EOF/);
    assert.match(bytes.toString('latin1'), /D:20261031235959\+00'00'/);
  }
  assert.equal(res.totales.resultado,2840);
});
test('Rechaza meses inválidos y no modifica los datos de entrada', () => {
  assert.throws(()=>calcularDatosInformesMensuales({...datos,mes:'2026-13'}), /Mes no válido/);
  const anterior = JSON.stringify(datos);
  calcularDatosInformesMensuales(datos);
  assert.equal(JSON.stringify(datos),anterior);
});
