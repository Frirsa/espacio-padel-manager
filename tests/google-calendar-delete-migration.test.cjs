const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');
const migration = fs.readFileSync('supabase/migrations/20261228145831_google_calendar_borrados_pendientes.sql', 'utf8');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const BONO = '33333333-3333-4333-8333-333333333333';
async function fixture(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create table public.clases(id uuid primary key, estado text, facturable boolean, google_calendar_event_id text);
    create table public.bonos(id uuid primary key, grupo_id uuid, numero_clases int, clases_restantes int, activo boolean);
    create table public.clase_alumnos(clase_id uuid references clases(id) on delete cascade, bono_id uuid references bonos(id), usa_bono boolean);
    create table public.pagos(clase_id uuid references clases(id));
    create table public.series_clases(id uuid primary key);
    grant select, insert, update, delete on all tables in schema public to authenticated;
    insert into clases values ('${A}', 'realizada', true, 'evento-a'), ('${B}', 'programada', false, null);
    insert into bonos values ('${BONO}', null, 5, 0, false);
    insert into clase_alumnos values ('${A}', '${BONO}', true);
    insert into pagos values ('${A}');
  `);
  await db.exec(migration);
  return db;
}

test('el borrado transaccional conserva el ID incluso si falta el de Google y devuelve el bono', async t => {
  const db = await fixture(t);
  await db.exec('set role authenticated');
  const r = await db.query('select public.borrar_clases_atomico(array[$1::uuid,$2::uuid],null) as total', [A,B]);
  assert.equal(r.rows[0].total, 2);
  assert.equal((await db.query('select * from clases')).rows.length, 0);
  assert.equal((await db.query('select * from pagos')).rows.length, 0);
  const q = await db.query('select clase_id, google_calendar_event_id, estado from google_calendar_borrados_pendientes order by clase_id');
  assert.deepEqual(q.rows, [
    { clase_id:A, google_calendar_event_id:'evento-a', estado:'pendiente' },
    { clase_id:B, google_calendar_event_id:null, estado:'pendiente' }
  ]);
  assert.equal((await db.query('select clases_restantes from bonos')).rows[0].clases_restantes, 1);
});

test('si falla la transacción, no desaparece ninguna clase ni se publica la cola', async t => {
  const db = await fixture(t);
  await db.exec('set role authenticated');
  await db.exec('begin');
  await db.query('select public.borrar_clases_atomico(array[$1::uuid],null)', [A]);
  await db.exec('rollback');
  assert.equal((await db.query('select * from clases')).rows.length, 2);
  assert.equal((await db.query('select * from google_calendar_borrados_pendientes')).rows.length, 0);
  assert.equal((await db.query('select clases_restantes from bonos')).rows[0].clases_restantes, 0);
});

test('el vaciado directo de una copia de seguridad no encola borrados de Google', async t => {
  const db = await fixture(t);
  await db.exec('set role authenticated');
  await db.query('delete from clases where id=$1', [B]);
  assert.equal((await db.query('select * from google_calendar_borrados_pendientes')).rows.length, 0);
});

test('un usuario no autenticado no tiene acceso a la cola', async t => {
  const db = await fixture(t);
  await db.exec('set role anon');
  await assert.rejects(db.query('select * from google_calendar_borrados_pendientes'), /permission denied/);
});
