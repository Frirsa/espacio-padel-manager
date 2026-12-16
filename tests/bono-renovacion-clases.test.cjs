const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { PGlite } = require('@electric-sql/pglite');

const migration = fs.readFileSync('supabase/migrations/20261216105942_renovar_bonos_clases_programadas.sql', 'utf8');
const anterior = '33333333-3333-4333-8333-333333333333';
const alumnos = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'];
const datos = { alumno_id: alumnos[0], grupo_id: null, numero_clases: 10, clases_restantes: 10,
  importe_pagado: 380, fecha_compra: '2026-12-11', activo: true, estado_cobro: 'pagado',
  metodo_cobro: 'efectivo', fecha_cobro: '2026-12-11' };

async function fixture(t, aplicar = true) {
  const db = new PGlite(); t.after(() => db.close());
  await db.exec(`
    create role anon; create role authenticated; create schema auth;
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    set test.uid='11111111-1111-4111-8111-111111111111';
    create table bonos(id uuid primary key default gen_random_uuid(), alumno_id uuid, grupo_id uuid,
      numero_clases integer, clases_restantes integer, importe_pagado numeric, fecha_compra date,
      activo boolean, estado_cobro text, metodo_cobro text, fecha_cobro date);
    create table bono_alumnos(id uuid primary key default gen_random_uuid(), bono_id uuid references bonos(id), alumno_id uuid);
    create table bono_cobros(id uuid primary key default gen_random_uuid(), bono_id uuid references bonos(id),
      alumno_id uuid, importe numeric, estado text, metodo_cobro text, fecha_cobro date);
    create table clases(id uuid primary key default gen_random_uuid(), fecha date, hora_inicio time default '10:30',
      estado text, tipo text default 'propia', facturable boolean default true, modo_cobro text default 'por_alumno',
      importe_total numeric, cobrada boolean default false, observaciones text, motivo_cancelacion text);
    create table clase_alumnos(id uuid primary key default gen_random_uuid(), clase_id uuid references clases(id),
      alumno_id uuid, bono_id uuid references bonos(id), usa_bono boolean default true, importe numeric default 99,
      pagado boolean default true, asistio boolean default true);
    create table pagos(id uuid primary key default gen_random_uuid(), clase_id uuid references clases(id), alumno_id uuid,
      importe numeric, metodo text, estado text, fecha_pago date, notas text);
    insert into bonos(id,alumno_id,numero_clases,clases_restantes,importe_pagado,activo,estado_cobro)
      values('${anterior}','${alumnos[0]}',10,0,380,false,'pagado');
    insert into bono_cobros(bono_id,importe,estado) values('${anterior}',380,'pagado');
  `);
  await db.exec(fs.readFileSync('supabase/migrations/20261030132611_descuentos_clase_bono.sql', 'utf8'));
  await db.exec(fs.readFileSync('supabase/migrations/20261102143658_renovacion_bonos.sql', 'utf8'));
  await db.exec(fs.readFileSync('tests/fixtures/agenda-actualizar-clase.sql', 'utf8'));
  if (aplicar) await db.exec(migration);
  const renovar = async (id = anterior, cambios = {}, autorizados = alumnos) => {
    const d = { ...datos, ...cambios };
    const cobros = [{ alumno_id: null, importe: d.importe_pagado, estado: d.estado_cobro,
      metodo_cobro: d.metodo_cobro, fecha_cobro: d.fecha_cobro }];
    return (await db.query('select renovar_bono($1,$2::jsonb,$3::uuid[],$4::jsonb) id',
      [id, JSON.stringify(d), autorizados, JSON.stringify(cobros)])).rows[0].id;
  };
  const clase = async (fecha = '2026-12-16', estado = 'programada', bono = anterior, participantes = alumnos) => {
    const id = (await db.query('insert into clases(fecha,estado) values($1,$2) returning id', [fecha, estado])).rows[0].id;
    for (const alumno of participantes) await db.query('insert into clase_alumnos(clase_id,alumno_id,bono_id) values($1,$2,$3)', [id, alumno, bono]);
    return id;
  };
  const participantes = async id => (await db.query('select * from clase_alumnos where clase_id=$1 order by alumno_id', [id])).rows;
  const saldo = async id => (await db.query('select clases_restantes from bonos where id=$1', [id])).rows[0].clases_restantes;
  const estado = async (id, nuevoEstado = 'realizada') => db.query(
    'select agenda_actualizar_clase_atomica($1,$2,true,false,null,null,$3::jsonb)',
    [id, nuevoEstado, JSON.stringify(await participantes(id))]);
  return { db, renovar, clase, participantes, saldo, estado };
}

test('La renovación traslada una serie compartida, actualiza el precio y no consume clases anticipadas', async t => {
  const { db, renovar, clase, participantes, saldo, estado } = await fixture(t);
  const hoy = await clase(); const futura = await clase('2027-03-01');
  const historica = await clase('2026-12-10', 'realizada');
  const historial = await participantes(historica);
  const nuevo = await renovar();
  for (const id of [hoy, futura]) {
    const filas = await participantes(id);
    assert.ok(filas.every(p => p.bono_id === nuevo && p.usa_bono));
    assert.deepEqual(filas.map(p => Number(p.importe)), [12.67, 12.67, 12.66]);
  }
  assert.deepEqual(await participantes(historica), historial);
  assert.equal(await saldo(anterior), 0); assert.equal(await saldo(nuevo), 10);
  assert.equal((await db.query('select count(*)::int n from pagos')).rows[0].n, 0);
  await estado(hoy);
  assert.equal(await saldo(nuevo), 9); assert.equal(await saldo(anterior), 0);
  await estado(hoy); assert.equal(await saldo(nuevo), 9);
  await estado(hoy, 'programada'); assert.equal(await saldo(nuevo), 10);
  assert.equal((await db.query('select count(*)::int n from bono_cobros')).rows[0].n, 2);
});

test('Conserva cancelaciones, clases previas a la compra, otros bonos y alumnos no autorizados', async t => {
  const { db, renovar, clase, participantes } = await fixture(t);
  const excluidas = [await clase('2026-12-01'), await clase('2026-12-16', 'cancelada')];
  const sinBono = await clase();
  await db.query('update clase_alumnos set usa_bono=false where clase_id=$1', [sinBono]); excluidas.push(sinBono);
  const otroBono = (await db.query(`insert into bonos(alumno_id,numero_clases,clases_restantes,importe_pagado,activo)
    values($1,10,5,340,true) returning id`, [alumnos[0]])).rows[0].id;
  excluidas.push(await clase('2026-12-16', 'programada', otroBono));
  const antes = await Promise.all(excluidas.map(participantes));
  const parcial = await clase(); const nuevo = await renovar(anterior, {}, alumnos.slice(0, 2));
  assert.deepEqual(await Promise.all(excluidas.map(participantes)), antes);
  const filas = await participantes(parcial);
  assert.deepEqual(filas.map(p => p.bono_id), [nuevo, nuevo, anterior]);
});

test('La siguiente renovación vuelve a trasladar las reservas y conserva sesiones ya consumidas', async t => {
  const { db, renovar, clase, participantes, estado, saldo } = await fixture(t);
  const hoy = await clase(); const futura = await clase('2027-03-01');
  const primero = await renovar(); await estado(hoy);
  await db.query('update bonos set clases_restantes=0,activo=false where id=$1', [primero]);
  const segundo = await renovar(primero, { fecha_compra: '2027-02-01', fecha_cobro: '2027-02-01', importe_pagado: 420 });
  assert.ok((await participantes(hoy)).every(p => p.bono_id === primero));
  const filas = await participantes(futura);
  assert.ok(filas.every(p => p.bono_id === segundo));
  assert.equal(filas.reduce((s, p) => s + Number(p.importe), 0), 42);
  assert.equal(await saldo(segundo), 10);
});

test('La migración repara renovaciones existentes y se puede repetir sin alterar saldos ni cobros', async t => {
  const { db, renovar, clase, participantes, saldo } = await fixture(t, false);
  const hoy = await clase(); const realizada = await clase('2026-12-11', 'realizada');
  const historial = await participantes(realizada); const nuevo = await renovar();
  assert.ok((await participantes(hoy)).every(p => p.bono_id === anterior));
  const cobros = (await db.query('select * from bono_cobros order by id')).rows;
  await db.exec(migration);
  assert.ok((await participantes(hoy)).every(p => p.bono_id === nuevo));
  assert.deepEqual(await participantes(realizada), historial);
  const corregida = await participantes(hoy); await db.exec(migration);
  assert.deepEqual(await participantes(hoy), corregida);
  assert.deepEqual((await db.query('select * from bono_cobros order by id')).rows, cobros);
  assert.equal(await saldo(nuevo), 10); assert.equal(await saldo(anterior), 0);
});

test('Un fallo al trasladar participantes revierte el bono, el cobro y la renovación completos', async t => {
  const { db, renovar, clase, participantes } = await fixture(t);
  const id = await clase(); const antes = await participantes(id);
  await db.exec(`create function rechazar_traslado() returns trigger language plpgsql as $$
    begin raise exception 'Fallo simulado de traslado'; end; $$;
    create trigger fallo before update on clase_alumnos for each row execute function rechazar_traslado();`);
  await assert.rejects(renovar(), /Fallo simulado/);
  assert.deepEqual(await participantes(id), antes);
  assert.equal((await db.query('select count(*)::int n from bonos')).rows[0].n, 1);
  assert.equal((await db.query('select count(*)::int n from bono_cobros')).rows[0].n, 1);
  assert.equal((await db.query('select resolucion_renovacion from bonos')).rows[0].resolucion_renovacion, null);
  const seguridad = (await db.query(`select prosecdef,
    has_function_privilege('anon','public.renovar_bono(uuid,jsonb,uuid[],jsonb)','execute') anon
    from pg_proc where proname='renovar_bono'`)).rows[0];
  assert.equal(seguridad.prosecdef, false); assert.equal(seguridad.anon, false);
});
