const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');

const source = fs.readFileSync('lib/googleCalendarDelete.ts', 'utf8');
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText;
const mod = { exports: {} };
new Function('module', 'exports', transpiled)(mod, mod.exports);
const { verificarYBorrarEventosDeClase, conReintentoGoogle, demoraReintentoMinutos } = mod.exports;

const owner = 'clase-1';
const evento = (id, clase = owner, extra = {}) => ({
  id, status: 'confirmed', extendedProperties: { private: { espacioPadelManagerClaseId: clase } }, ...extra
});
const json = (body, status = 200) => Response.json(body, { status });
const sinCuerpo = status => new Response(null, { status });
function fake(initial, { listError, persistentDelete = false, paginated = false, deleteStatus = 204 } = {}) {
  const events = new Map(initial.map(item => [item.id, item]));
  const calls = [];
  const solicitar = async (suffix, options) => {
    const url = new URL('https://google.test/events' + suffix);
    const method = options.method;
    calls.push({ suffix, method });
    if (url.pathname === '/events') {
      assert.equal(method, 'GET');
      assert.equal(url.searchParams.get('privateExtendedProperty'), 'espacioPadelManagerClaseId=' + owner);
      if (listError) return json({}, listError);
      const all = [...events.values()].filter(item => item.extendedProperties?.private?.espacioPadelManagerClaseId === owner);
      if (paginated && all.length > 1 && !url.searchParams.get('pageToken')) {
        return json({ items: all.slice(0, 1), nextPageToken: 'next' });
      }
      return json({ items: url.searchParams.get('pageToken') ? all.slice(1) : all });
    }
    const id = decodeURIComponent(url.pathname.slice('/events/'.length));
    if (method === 'GET') return events.has(id) ? json(events.get(id)) : json({}, 404);
    assert.equal(method, 'DELETE');
    assert.equal(url.searchParams.get('sendUpdates'), 'none');
    if (!persistentDelete) events.delete(id);
    return sinCuerpo(deleteStatus);
  };
  return { events, calls, solicitar };
}

test('sin eventId: encuentra y elimina todos los duplicados con paginación, no otras clases', async () => {
  const f = fake([evento('uno'), evento('dos'), evento('ajeno', 'clase-2')], { paginated: true });
  assert.deepEqual(await verificarYBorrarEventosDeClase(owner, null, f.solicitar, async () => true), { eliminados: 2, restaurada: false });
  assert.deepEqual([...f.events.keys()], ['ajeno']);
});
test('eventId obsoleto 404: busca el otro ID de la clase y confirma', async () => {
  const f = fake([evento('correcto')]);
  assert.equal((await verificarYBorrarEventosDeClase(owner, 'antiguo', f.solicitar, async () => true)).eliminados, 1);
  assert.equal(f.events.size, 0);
});
test('eventId guardado pertenece a otra clase: nunca se borra', async () => {
  const f = fake([evento('correcto'), evento('ajeno', 'clase-2')]);
  await verificarYBorrarEventosDeClase(owner, 'ajeno', f.solicitar, async () => true);
  assert.deepEqual([...f.events.keys()], ['ajeno']);
});
test('error de búsqueda no equivale a lista vacía', async () => {
  const f = fake([evento('correcto')], { listError: 503 });
  await assert.rejects(verificarYBorrarEventosDeClase(owner, 'correcto', f.solicitar, async () => true), /HTTP 503/);
  assert.equal(f.calls.some(c => c.method === 'DELETE'), false);
});
test('404 en DELETE no es éxito si la verificación aún encuentra un evento', async () => {
  const f = fake([evento('correcto')], { persistentDelete: true, deleteStatus: 404 });
  await assert.rejects(verificarYBorrarEventosDeClase(owner, 'correcto', f.solicitar, async () => true), /todavía conserva/);
});
test('204 en DELETE tampoco basta si la verificación encuentra un evento', async () => {
  const f = fake([evento('correcto')], { persistentDelete: true });
  await assert.rejects(verificarYBorrarEventosDeClase(owner, 'correcto', f.solicitar, async () => true), /todavía conserva/);
});
test('si la clase existe/restaurada no se toca Google', async () => {
  const f = fake([evento('correcto')]);
  assert.deepEqual(await verificarYBorrarEventosDeClase(owner, 'correcto', f.solicitar, async () => false), { eliminados: 0, restaurada: true });
  assert.equal(f.calls.length, 0);
});
test('evento guardado sin propiedad privada exige revisión y no se borra', async () => {
  const f = fake([{ id: 'legacy', status: 'confirmed' }]);
  await assert.rejects(verificarYBorrarEventosDeClase(owner, 'legacy', f.solicitar, async () => true), /identificador de clase/);
  assert.equal(f.calls.some(c => c.method === 'DELETE'), false);
});
test('un evento recurrente se deja intacto', async () => {
  const f = fake([evento('serie', owner, { recurrence: ['RRULE:FREQ=WEEKLY'] })]);
  await assert.rejects(verificarYBorrarEventosDeClase(owner, 'serie', f.solicitar, async () => true), /recurrente/);
  assert.equal(f.calls.some(c => c.method === 'DELETE'), false);
});
test('reintenta red/429 y devuelve respuesta exitosa; backoff persistente acotado', async () => {
  let intentos = 0;
  const pausas = [];
  const r = await conReintentoGoogle(async () => {
    intentos++;
    if (intentos === 1) throw Error('network');
    return intentos === 2 ? json({}, 429) : json({});
  }, async ms => { pausas.push(ms); });
  assert.equal(r.status, 200);
  assert.equal(intentos, 3);
  assert.deepEqual(pausas, [250, 500]);
  assert.deepEqual([demoraReintentoMinutos(0), demoraReintentoMinutos(1), demoraReintentoMinutos(10)], [1, 2, 60]);
});
