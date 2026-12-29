const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const React = require('react');
const jsx = require('react/jsx-runtime');
const { renderToStaticMarkup } = require('react-dom/server');

function cargar(ruta, dependencias = {}) {
  const exports = {};
  const codigo = ts.transpileModule(fs.readFileSync(ruta, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  vm.runInNewContext(codigo, { exports, require: nombre => {
    if (nombre in dependencias) return dependencias[nombre];
    if (nombre === 'react') return React;
    if (nombre === 'react/jsx-runtime') return jsx;
    throw new Error('Dependencia inesperada: ' + nombre);
  } });
  return exports;
}

const economia = cargar('lib/economia.ts');
const campos = cargar('components/clases/CamposPistaCancelacion.tsx');
const vacio = { default: () => null };
const acciones = cargar('components/agenda/AccionesRapidasClase.tsx', {
  '../../lib/economia': economia,
  '../clases/CamposPistaCancelacion': campos,
  '../bonos/DescuentoClaseBono': vacio,
  './EtiquetaMonitor': vacio,
  '../../lib/supabase': { supabase: {} },
  '../../lib/googleCalendarClient': {},
});
const fecha = '2026-11-12';
const clase = {
  id: 'clase', fecha, hora_inicio: '10:00:00', duracion_minutos: 60,
  tipo: 'propia', estado: 'realizada', facturable: true, cobrada: false,
  grupo_id: null, modo_cobro: 'total', importe_total: 40,
  coste_pista: 6, coste_pista_cancelacion: null, observaciones: null,
  ubicaciones: { nombre: 'Alfaz', tipo: 'pago' },
  clase_alumnos: [{ id: 'p', alumno_id: 'a', importe: 40, usa_bono: false,
    pagado: false, asistio: true, alumnos: { id: 'a', nombre: 'Alumno', apellidos: null, apodo: null } }],
};

function render(clase) {
  return renderToStaticMarkup(React.createElement(acciones.default, {
    clase, volverA: '/agenda', onCerrar() {}, async onClaseActualizada() {}
  }));
}

test('Ficha rápida: muestra coste real debajo de la ubicación para clases realizadas y programadas', () => {
  for (const estado of ['realizada', 'programada']) {
    const html = render({ ...clase, estado });
    assert.match(html, /Coste de pista: <strong[^>]*>6,00\s*€<\/strong>/);
    assert.ok(html.indexOf('Alfaz') < html.indexOf('Coste de pista:'));
  }
});

test('Ficha rápida: muestra únicamente la pista abonada en una cancelación', () => {
  for (const facturable of [true, false]) {
    const html = render({ ...clase, estado: 'cancelada', facturable, coste_pista: 8, coste_pista_cancelacion: 3.5 });
    assert.match(html, /Coste de pista: <strong[^>]*>3,50\s*€<\/strong>/);
    assert.doesNotMatch(html, /Coste de pista: <strong[^>]*>8,00/);
  }
});

test('Ficha rápida: oculta costes cero, desconocidos o cancelaciones sin coste', () => {
  for (const datos of [
    { coste_pista: 0 }, { coste_pista: null }, { coste_pista: undefined },
    { estado: 'cancelada', coste_pista: 8, coste_pista_cancelacion: 0 },
    { estado: 'cancelada', coste_pista: 8, coste_pista_cancelacion: null },
  ]) assert.doesNotMatch(render({ ...clase, ...datos }), /Coste de pista:/);
});

test('Ficha corta: una reserva cancelada sin alumnos conserva su coste y no muestra participantes inexistentes', () => {
  const html = render({ ...clase, concepto_clase: 'Reserva de pista no utilizada',
    clase_alumnos: [], numero_participantes: null, estado: 'cancelada',
    facturable: false, coste_pista: 8, coste_pista_cancelacion: 8 });
  assert.match(html, /Reserva de pista no utilizada/);
  assert.match(html, /Coste de pista: <strong[^>]*>8,00\s*€<\/strong>/);
  assert.doesNotMatch(html, / personas/);
});

test('Al pulsar una clase en Agenda, la ficha recibe su coste de pista sin modificarlo', () => {
  let seleccion = null;
  const listado = cargar('components/agenda/ListadoAgenda.tsx', {
    react: { useState: () => [seleccion, siguiente => { seleccion = siguiente; }] },
    './EtiquetaMonitor': vacio,
    './NotaClaseRapida': vacio,
    './AccionesRapidasClase': acciones,
  });
  const datos = { ...clase, estado: 'cancelada', coste_pista: 8, coste_pista_cancelacion: 6 };
  const props = { clasesAgrupadas: [[fecha, [datos]]], noDisponibilidades: [],
    fechaSeleccionada: fecha, hoy: fecha, cargando: false, totalClases: 1,
    async onClaseActualizada() {}, formatearCabeceraFecha: f => f,
    calcularHorario: () => ({ horaInicio: '10:00', horaFin: '11:00' }), textoTipo: t => t };
  function buscar(nodo, predicado) {
    if (Array.isArray(nodo)) return nodo.flatMap(n => buscar(n, predicado));
    if (!nodo || typeof nodo !== 'object') return [];
    return [...(predicado(nodo) ? [nodo] : []), ...buscar(nodo.props?.children, predicado)];
  }
  const [boton] = buscar(listado.default(props), n => n.type === 'button' && n.props['aria-label']?.startsWith('Abrir clase de'));
  assert.ok(boton);
  boton.props.onClick();
  const [ficha] = buscar(listado.default(props), n => n.type === acciones.default);
  assert.ok(ficha);
  assert.equal(ficha.props.clase, datos);
  assert.match(render(ficha.props.clase), /Coste de pista: <strong[^>]*>6,00\s*€<\/strong>/);
});
