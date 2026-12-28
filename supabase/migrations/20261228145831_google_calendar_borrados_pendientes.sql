-- Cola transaccional de eliminaciones ordinarias de clases en Manager.
-- No capturar el vaciado/restauración masiva de una copia de seguridad.
create table public.google_calendar_borrados_pendientes (
  clase_id uuid primary key,
  google_calendar_event_id text,
  generacion uuid not null default gen_random_uuid(),
  creado_en timestamptz not null default now(),
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'verificado', 'restaurada')),
  intentos integer not null default 0 check (intentos >= 0),
  proximo_intento timestamptz not null default now(),
  resuelto_en timestamptz,
  ultimo_error text
);
create index google_calendar_borrados_proximo_intento_idx
  on public.google_calendar_borrados_pendientes (proximo_intento, creado_en)
  where estado = 'pendiente';

alter table public.google_calendar_borrados_pendientes enable row level security;
revoke all on table public.google_calendar_borrados_pendientes from public, anon, authenticated;
grant select, insert, update on table public.google_calendar_borrados_pendientes to authenticated;
-- El Manager es una academia única: las clases son compartidas por los
-- usuarios autenticados (misma política de acceso que public.clases).
create policy "Usuarios de Manager consultan borrados de Google"
  on public.google_calendar_borrados_pendientes for select to authenticated using (true);
create policy "Solo registrar clases existentes de Manager"
  on public.google_calendar_borrados_pendientes for insert to authenticated
  with check (exists (select 1 from public.clases c where c.id = clase_id));
create policy "Usuarios de Manager actualizan borrados de Google"
  on public.google_calendar_borrados_pendientes for update to authenticated using (true) with check (true);

CREATE OR REPLACE FUNCTION public.borrar_clases_atomico(p_clase_ids uuid[], p_serie_id uuid DEFAULT NULL::uuid)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_total integer := 0;
  v_reg record;
  v_numero_clases integer;
  v_restantes integer;
  v_restantes_nuevas integer;
begin
  if p_clase_ids is null or cardinality(p_clase_ids) = 0 then
    return 0;
  end if;

  perform 1
  from public.clases
  where id = any(p_clase_ids)
  for update;

  select count(*)
  into v_total
  from public.clases
  where id = any(p_clase_ids);

  -- Calculamos primero cuantos usos de bono hay que devolver.
  for v_reg in
    with usos_por_clase as (
      select
        c.id as clase_id,
        ca.bono_id,
        b.grupo_id,
        count(*)::integer as participantes
      from public.clases c
      join public.clase_alumnos ca
        on ca.clase_id = c.id
      join public.bonos b
        on b.id = ca.bono_id
      where c.id = any(p_clase_ids)
        and ca.usa_bono = true
        and ca.bono_id is not null
        and (
          c.estado = 'realizada'
          or (c.estado = 'cancelada' and c.facturable = true)
        )
      group by c.id, ca.bono_id, b.grupo_id
    )
    select
      bono_id,
      sum(
        case
          when grupo_id is not null then 1
          else participantes
        end
      )::integer as cantidad
    from usos_por_clase
    group by bono_id
  loop
    select numero_clases, clases_restantes
    into v_numero_clases, v_restantes
    from public.bonos
    where id = v_reg.bono_id
    for update;

    if not found then
      raise exception 'No se pudo localizar uno de los bonos al borrar la clase.';
    end if;

    v_restantes_nuevas := least(
      v_numero_clases,
      v_restantes + v_reg.cantidad
    );

    update public.bonos
    set
      clases_restantes = v_restantes_nuevas,
      activo = v_restantes_nuevas > 0
    where id = v_reg.bono_id;
  end loop;

  delete from public.pagos
  where clase_id = any(p_clase_ids);

  -- Registrar el trabajo de Google antes de borrar, dentro de la misma
  -- transacción. Si el borrado falla, también se revierte esta cola.
  insert into public.google_calendar_borrados_pendientes
    (clase_id, google_calendar_event_id)
  select id, google_calendar_event_id
    from public.clases
    where id = any(p_clase_ids)
  on conflict (clase_id) do update set
    google_calendar_event_id = excluded.google_calendar_event_id,
    generacion = gen_random_uuid(),
    creado_en = now(),
    estado = 'pendiente',
    intentos = 0,
    proximo_intento = now(),
    resuelto_en = null,
    ultimo_error = null;

  delete from public.clases
  where id = any(p_clase_ids);

  if p_serie_id is not null then
    delete from public.series_clases
    where id = p_serie_id;
  end if;

  return v_total;
end;
$function$;

