const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');

function cargar(ruta, dependencias = {}) {
  const exports = {};
  const codigo = ts.transpileModule(fs.readFileSync(ruta, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  vm.runInNewContext(codigo, { exports, require: (nombre) => {
    if (dependencias[nombre]) return dependencias[nombre];
    throw new Error(`Dependencia inesperada: ${nombre}`);
  } });
  return exports;
}
const economia = cargar('lib/economia.ts');
const { agruparReservas, sumarReservas, estadoReserva, fechasMes, formatearDuracion } = cargar('lib/reservasPistas.ts', { './economia': economia });
const reserva = { id: 'a', fecha: '2026-12-03', hora_inicio: '09:00:00', duracion_minutos: 60,
  estado: 'realizada', coste_pista: 8, ubicacion_id: 'alfaz', ubicaciones: { nombre: 'Alfaz' } };

test('Agrupa por club y día, mantiene reservas simultáneas y ordena los horarios', () => {
  const datos = [
    { ...reserva, id: 'b', hora_inicio: '10:00:00', duracion_minutos: 90, coste_pista: 12 },
    { ...reserva, id: 'c', fecha: '2026-12-04' }, reserva,
    { ...reserva, id: 'd', ubicacion_id: 'iql', ubicaciones: { nombre: 'IQL' }, coste_pista: 6 },
    { ...reserva, id: 'e', pista_nombre: 'Pista 2' },
  ];
  const resultado = agruparReservas(datos);
  assert.equal(resultado.length, 2);
  const alfaz = resultado[0];
  assert.equal(alfaz.nombre, 'Alfaz');
  assert.equal(alfaz.total, 36);
  assert.equal(alfaz.dias[0].cantidad, 3);
  assert.equal(alfaz.dias[0].total, 28);
  assert.equal(alfaz.dias[0].minutos, 210);
  assert.equal(alfaz.dias[0].reservas[2].id, 'b');
  assert.equal(alfaz.dias[1].total, 8);
  assert.equal(sumarReservas(datos).total, resultado.reduce((s, c) => s + c.total, 0));
  assert.equal(datos[0].id, 'b');
});

test('Separa el coste registrado del previsto y respeta cancelaciones con y sin coste', () => {
  const datos = [reserva,
    { ...reserva, id: 'b', estado: 'programada', coste_pista: 12 },
    { ...reserva, id: 'c', estado: 'cancelada', facturable: false, coste_pista_cancelacion: 6 },
    { ...reserva, id: 'd', estado: 'cancelada', facturable: true, coste_pista_cancelacion: 0 },
    { ...reserva, id: 'e', estado: 'cancelada', coste_pista_cancelacion: null },
  ];
  const t = sumarReservas(datos);
  assert.equal(t.registrado, 14);
  assert.equal(t.previsto, 12);
  assert.equal(t.total, 26);
  assert.equal(t.cantidad, 5);
  assert.equal(t.canceladas, 3);
  assert.equal(t.minutos, 120);
  assert.equal(estadoReserva(datos[2]), 'Cancelada · con coste');
  assert.equal(estadoReserva(datos[3]), 'Cancelada · sin coste');
  assert.equal(estadoReserva(datos[4]), 'Cancelada · coste sin registrar');
});

test('Conserva céntimos, reservas gratuitas, ubicaciones retiradas y nombres libres', () => {
  const datos = [
    { ...reserva, coste_pista: '0.10' }, { ...reserva, id: 'b', coste_pista: '0.20' },
    { ...reserva, id: 'c', coste_pista: 0, ubicacion_id: 'otro', ubicaciones: { nombre: 'Alfaz' } },
    { ...reserva, id: 'd', ubicacion_id: null, ubicaciones: null, pista_nombre: 'Club nuevo' },
    { ...reserva, id: 'e', ubicacion_id: null, ubicaciones: null },
  ];
  const r = agruparReservas(datos);
  assert.equal(r.length, 4);
  assert.equal(r.find((c) => c.clave === 'alfaz').total, 0.3);
  assert.equal(r.find((c) => c.clave === 'otro').cantidad, 1);
  assert.equal(r.find((c) => c.nombre === 'Club nuevo').total, 8);
  assert.equal(r.find((c) => c.nombre === 'Sin ubicación').total, 8);
  assert.equal(sumarReservas([]).total, 0);
});

test('El periodo de mes completo contempla años bisiestos y el cambio de año', () => {
  assert.equal(fechasMes('2028-02').hasta, '2028-02-29');
  assert.equal(fechasMes('2026-02').hasta, '2026-02-28');
  assert.equal(fechasMes('2026-12').hasta, '2026-12-31');
  assert.equal(fechasMes('2026-04').hasta, '2026-04-30');
  assert.equal(formatearDuracion(150), '2 h 30 min');
});
