const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
function cargar(path, importar = require) {
  const source = fs.readFileSync(path, 'utf8');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText;
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', js)(mod, mod.exports, importar);
  return mod.exports;
}
const helper = cargar('lib/googleCalendarDelete.ts');
const { procesarBorradoDeClase, reintentarBorradosPendientes } = cargar(
  'lib/googleCalendarDeleteQueue.ts', name => {
    assert.equal(name, './googleCalendarDelete');
    return helper;
  }
);
const ID = '11111111-1111-4111-8111-111111111111';
const auth = 'Bearer test';
function fixture(t, { fila = true, claseExiste = false, googleFalla = false } = {}) {
  const oldFetch = global.fetch;
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const oldKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://supabase.test';
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = 'test-key';
  t.after(() => {
    global.fetch = oldFetch;
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl;
    if (oldKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = oldKey;
  });
  const row = { clase_id: ID, google_calendar_event_id: null, generacion: 'gen', estado: 'pendiente', intentos: 0 };
  const llamadas = [];
  global.fetch = async (input, options) => {
    const url = new URL(input);
    assert.equal(options.headers.Authorization, auth);
    const tabla = url.pathname.slice('/rest/v1/'.length);
    llamadas.push({ tabla, method: options.method || 'GET', query: url.searchParams });
    if (tabla === 'clases') return Response.json(claseExiste ? [{ id: ID }] : []);
    if (options.method === 'PATCH') {
      assert.equal(url.searchParams.get('generacion'), 'eq.gen');
      assert.equal(url.searchParams.get('estado'), 'eq.pendiente');
      Object.assign(row, JSON.parse(options.body));
      return new Response(null, { status: 204 });
    }
    if (options.method === 'HEAD') return new Response(null, {
      status: 200, headers: { 'content-range': row.estado === 'pendiente' ? '0-0/1' : '*/0' }
    });
    if (url.searchParams.get('proximo_intento')) {
      assert.equal(url.searchParams.get('estado'), 'eq.pendiente');
      assert.equal(url.searchParams.get('limit'), '5');
      return Response.json(fila && row.estado === 'pendiente' ? [row] : []);
    }
    assert.equal(url.searchParams.get('clase_id'), 'eq.' + ID);
    return Response.json(fila ? [row] : []);
  };
  let googleCalls = 0;
  let fallaGoogle = googleFalla;
  const google = async () => async () => {
    googleCalls++;
    return Response.json(fallaGoogle ? {} : { items: [] }, { status: fallaGoogle ? 503 : 200 });
  };
  return { row, llamadas, google, googleCalls: () => googleCalls, recuperaGoogle: () => { fallaGoogle = false; } };
}

test('la cola se completa únicamente tras verificar la ausencia en Google', async t => {
  const f = fixture(t);
  const r = await procesarBorradoDeClase(auth, ID, f.google);
  assert.equal(r.verificado, true);
  assert.equal(f.row.estado, 'verificado');
  assert.equal(f.googleCalls(), 2);
  assert.ok(f.row.resuelto_en);
});
test('no se permite un borrado arbitrario sin fila transaccional', async t => {
  const f = fixture(t, { fila: false });
  await assert.rejects(procesarBorradoDeClase(auth, ID, f.google), /No consta/);
  assert.equal(f.googleCalls(), 0);
});
test('una clase restaurada queda resuelta sin tocar Google', async t => {
  const f = fixture(t, { claseExiste: true });
  const r = await procesarBorradoDeClase(auth, ID, f.google);
  assert.equal(r.restaurada, true);
  assert.equal(f.row.estado, 'restaurada');
  assert.equal(f.googleCalls(), 0);
});
test('fallo de Google conserva la tarea con siguiente intento; el procesador la verifica después', async t => {
  const f = fixture(t, { googleFalla: true });
  await assert.rejects(procesarBorradoDeClase(auth, ID, f.google), /HTTP 503/);
  assert.equal(f.row.estado, 'pendiente');
  assert.equal(f.row.intentos, 1);
  assert.ok(Date.parse(f.row.proximo_intento) > Date.now());
  assert.match(f.row.ultimo_error, /503/);
  f.recuperaGoogle();
  // El mock simula que ya ha vencido el plazo de reintento.
  const r = await reintentarBorradosPendientes(auth, f.google);
  assert.equal(f.row.estado, 'verificado');
  assert.equal(r.pendientes, 0);
});
