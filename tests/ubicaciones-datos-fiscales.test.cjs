const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const jsx = require('react/jsx-runtime');
const { PGlite } = require('@electric-sql/pglite');

const datosFiscal = {
  razon_social: 'Entidad de prueba, S.L.',
  direccion_fiscal: 'Calle de prueba 10\n00000 Municipio, Provincia',
  nif_fiscal: 'B00000000'
};
const ubicacion = {
  id: 'a', nombre: 'Pista de prueba', tipo: 'pago', direccion: 'Entrada habitual',
  coste_pista: 8, activa: true, razon_social: null, direccion_fiscal: null, nif_fiscal: null
};
function nodos(root, predicate) {
  if (Array.isArray(root)) return root.flatMap(n => nodos(n, predicate));
  if (!root || typeof root !== 'object') return [];
  return [...(predicate(root) ? [root] : []), ...nodos(root.props?.children, predicate)];
}
const texto = n => Array.isArray(n) ? n.map(texto).join('') : n?.props ? texto(n.props.children) : typeof n === 'string' ? n : '';
const tick = () => new Promise(resolve => setImmediate(resolve));
async function montar(filas = [ubicacion]) {
  const estados = [], efectos = [], llamadas = [];
  let cursor = 0;
  let registros = filas.map(fila => ({ ...fila }));
  const react = {
    useEffect(fn) { if (!efectos.length) efectos.push(fn); },
    useState(initial) {
      const i = cursor++;
      if (!(i in estados)) estados[i] = typeof initial === 'function' ? initial() : initial;
      return [estados[i], v => { estados[i] = typeof v === 'function' ? v(estados[i]) : v; }];
    }
  };
  const supabase = { from(tabla) {
    let operacion = 'select', datos, id;
    const chain = {
      select() { return this; }, order() { return this; }, not() { return this; },
      insert(v) { operacion = 'insert'; datos = v; return this; },
      update(v) { operacion = 'update'; datos = v; return this; },
      eq(_, valor) { id = valor; return this; },
      then(resolve) {
        if (operacion === 'select') return resolve({ data: tabla === 'ubicaciones' ? registros : [], error: null });
        llamadas.push({ tabla, operacion, datos: JSON.parse(JSON.stringify(datos)), id });
        if (tabla === 'ubicaciones' && operacion === 'update') registros = registros.map(f => f.id === id ? { ...f, ...datos } : f);
        if (tabla === 'ubicaciones' && operacion === 'insert') registros = [...registros, { id: 'nueva', ...datos }];
        return resolve({ error: null });
      }
    };
    return chain;
  }};
  const exports = {};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/ubicaciones/page.tsx','utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX }
  }).outputText, { exports, require: n => n === 'react' ? react : n === 'react/jsx-runtime' ? jsx : { supabase },
    window: { scrollTo() {} }, Date });
  const render = () => { cursor = 0; return exports.default(); };
  render(); efectos[0](); await tick();
  const campo = nombre => nodos(render(), n => n.props?.name === nombre)[0];
  const poner = (nombre, valor) => campo(nombre).props.onChange({ target: { value: valor } });
  const click = (t, i = 0) => nodos(render(), n => n.type === 'button' && texto(n).trim() === t)[i].props.onClick();
  const save = async () => { await nodos(render(), n => n.type === 'form')[0].props.onSubmit({ preventDefault() {} }); await tick(); };
  return { render, campo, poner, click, save, llamadas };
}

test('Editar ubicación permite guardar y volver a abrir sus datos fiscales sin cambiar sus datos habituales', async () => {
  const app = await montar();
  app.click('Editar');
  for (const [campo, valor] of Object.entries(datosFiscal)) {
    assert.equal(app.campo(campo).props.value, '');
    app.poner(campo, '  ' + valor + '  ');
  }
  await app.save();
  assert.deepEqual(app.llamadas[0], { tabla: 'ubicaciones', operacion: 'update',
    id: 'a', datos: { nombre: ubicacion.nombre, tipo: ubicacion.tipo, direccion: ubicacion.direccion,
      ...datosFiscal, coste_pista: 8, activa: true } });
  app.click('Editar');
  for (const [campo, valor] of Object.entries(datosFiscal)) assert.equal(app.campo(campo).props.value, valor);
});

test('Crear ubicación sin datos fiscales sigue siendo posible y guarda los campos opcionales como nulos', async () => {
  const app = await montar([]);
  const nombre = nodos(app.render(), n => n.type === 'input' && n.props.placeholder === 'Ej. IQL')[0];
  nombre.props.onChange({ target: { value: 'Nueva pista' } });
  for (const campo of Object.keys(datosFiscal)) {
    assert.equal(Boolean(app.campo(campo).props.required), false);
    app.poner(campo, '   ');
  }
  await app.save();
  const { datos, operacion } = app.llamadas[0];
  assert.equal(operacion, 'insert');
  assert.equal(datos.nombre, 'Nueva pista');
  for (const campo of Object.keys(datosFiscal)) assert.equal(datos[campo], null);
});

test('Cambiar de ficha o cancelar edición no reutiliza los datos fiscales de otra ubicación', async () => {
  const app = await montar([{ ...ubicacion, ...datosFiscal }, { ...ubicacion, id: 'b', nombre: 'Otra pista' }]);
  app.click('Editar');
  assert.equal(app.campo('nif_fiscal').props.value, datosFiscal.nif_fiscal);
  app.click('Editar', 1);
  for (const campo of Object.keys(datosFiscal)) assert.equal(app.campo(campo).props.value, '');
  app.poner('razon_social', 'Cambio no guardado');
  app.click('Cancelar edición');
  assert.equal(app.campo('razon_social').props.value, '');
  assert.equal(app.llamadas.length, 0);
});

test('Borrar voluntariamente un dato fiscal no modifica el nombre o dirección habitual', async () => {
  const app = await montar([{ ...ubicacion, ...datosFiscal }]);
  app.click('Editar'); app.poner('nif_fiscal', ''); await app.save();
  assert.equal(app.llamadas[0].datos.nif_fiscal, null);
  assert.equal(app.llamadas[0].datos.razon_social, datosFiscal.razon_social);
  assert.equal(app.llamadas[0].datos.direccion, ubicacion.direccion);
});

test('Migración aditiva: conserva las ubicaciones antiguas, es repetible y no amplía acceso a anónimos', async t => {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated;
    create table public.ubicaciones (id text primary key, nombre text not null, direccion text, coste_pista numeric default 0);
    insert into public.ubicaciones values ('a','Pista','Entrada',8);
    alter table public.ubicaciones enable row level security;
    grant select,insert,update on public.ubicaciones to authenticated;
    create policy gestion on public.ubicaciones for all to authenticated using (true) with check (true);`);
  const sql = fs.readFileSync('supabase/migrations/20261229105623_datos_fiscales_ubicaciones.sql','utf8');
  await db.exec(sql); await db.exec(sql);
  const fila = (await db.query("select * from public.ubicaciones where id='a'")).rows[0];
  assert.equal(fila.nombre, 'Pista'); assert.equal(fila.direccion, 'Entrada'); assert.equal(Number(fila.coste_pista), 8);
  for (const campo of Object.keys(datosFiscal)) assert.equal(fila[campo], null);
  await db.exec('set role authenticated');
  await db.query("update public.ubicaciones set razon_social=$1, direccion_fiscal=$2, nif_fiscal=$3 where id='a'", Object.values(datosFiscal));
  const guardada = (await db.query("select razon_social,direccion_fiscal,nif_fiscal from public.ubicaciones where id='a'")).rows[0];
  assert.deepEqual(guardada, datosFiscal);
  await db.exec("insert into public.ubicaciones(id,nombre) values ('b','Antigua copia')");
  const restaurada = (await db.query("select razon_social from public.ubicaciones where id='b'")).rows[0];
  assert.equal(restaurada.razon_social, null);
  await db.exec('reset role; set role anon');
  await assert.rejects(db.query('select nif_fiscal from public.ubicaciones'), /permission denied/);
});

test('Domicilio fiscal tiene cuatro líneas visibles y sigue siendo ampliable', async () => {
  const app = await montar([{ ...ubicacion, ...datosFiscal }]);
  app.click('Editar');
  const domicilio = app.campo('direccion_fiscal');
  assert.equal(domicilio.type, 'textarea');
  assert.equal(domicilio.props.rows, 4);
  assert.match(domicilio.props.className, /\bresize-y\b/);
  assert.equal(domicilio.props.value, datosFiscal.direccion_fiscal);
});

test('La tarjeta del directorio muestra los tres datos fiscales completos con saltos de línea', async () => {
  const app = await montar([{ ...ubicacion, ...datosFiscal }]);
  const [tarjeta] = nodos(app.render(), n => n.type === 'article');
  const [fiscal] = nodos(tarjeta, n => n.type === 'section' && n.props['aria-label'] === 'Datos fiscales');
  assert.ok(fiscal);
  assert.deepEqual(nodos(fiscal, n => n.type === 'dt').map(texto), ['Nombre fiscal / razón social', 'Domicilio fiscal', 'NIF / CIF']);
  const valores = nodos(fiscal, n => n.type === 'dd');
  assert.deepEqual(valores.map(texto), Object.values(datosFiscal));
  assert.match(valores[1].props.className, /whitespace-pre-line/);
  assert.doesNotMatch(valores[1].props.className, /truncate|line-clamp/);
});

test('Las tarjetas sin información fiscal no muestran sección y las parciales solo muestran valores guardados', async () => {
  const app = await montar([ubicacion, { ...ubicacion, id: 'b', nombre: 'Otra pista', nif_fiscal: datosFiscal.nif_fiscal, razon_social: ' ' }]);
  const tarjetas = nodos(app.render(), n => n.type === 'article');
  const seccion = t => nodos(t, n => n.type === 'section' && n.props['aria-label'] === 'Datos fiscales');
  assert.equal(seccion(tarjetas[0]).length, 0);
  assert.equal(seccion(tarjetas[1]).length, 1);
  assert.deepEqual(nodos(seccion(tarjetas[1])[0], n => n.type === 'dd').map(texto), [datosFiscal.nif_fiscal]);
});
