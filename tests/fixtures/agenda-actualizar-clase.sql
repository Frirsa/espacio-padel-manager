-- Función de producción sin modificaciones, usada para verificar el consumo.
CREATE OR REPLACE FUNCTION public.agenda_actualizar_clase_atomica(p_clase_id uuid, p_estado text, p_facturable boolean, p_cobrada boolean, p_observaciones text, p_motivo_cancelacion text, p_participantes jsonb, p_metodos_pago jsonb DEFAULT '{}'::jsonb, p_metodo_pago_total text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  v_tipo text;
  v_estado_anterior text;
  v_facturable_anterior boolean;
  v_modo_cobro text;
  v_importe_total numeric;
  v_fecha date;

  v_consumia_antes boolean;
  v_consumira_ahora boolean;
  v_uso_anterior jsonb := '{}'::jsonb;
  v_uso_nuevo jsonb := '{}'::jsonb;

  v_total_participantes integer := 0;
  v_total_json integer := 0;
  v_total_ids_json integer := 0;

  v_metodos_anteriores jsonb := '{}'::jsonb;
  v_metodo_total_anterior text;
  v_num_normales integer := 0;
  v_todos_pagados boolean := false;

  v_bono_key text;
  v_anterior integer;
  v_nuevo integer;
  v_diferencia integer;
  v_numero_clases integer;
  v_restantes integer;
  v_restantes_nuevas integer;

  v_item jsonb;
  v_genera_cobro boolean;
begin
  if p_clase_id is null then
    raise exception 'Falta la clase que se quiere actualizar.';
  end if;

  if p_estado not in ('programada', 'realizada', 'cancelada') then
    raise exception 'Estado de clase no valido.';
  end if;

  if p_participantes is null or jsonb_typeof(p_participantes) <> 'array' then
    raise exception 'Los participantes de la clase no son validos.';
  end if;

  select
    tipo,
    estado,
    facturable,
    coalesce(modo_cobro, 'por_alumno'),
    importe_total,
    fecha
  into
    v_tipo,
    v_estado_anterior,
    v_facturable_anterior,
    v_modo_cobro,
    v_importe_total,
    v_fecha
  from public.clases
  where id = p_clase_id
  for update;

  if not found then
    raise exception 'La clase ya no existe.';
  end if;

  select count(*)
  into v_total_participantes
  from public.clase_alumnos
  where clase_id = p_clase_id;

  v_total_json := jsonb_array_length(p_participantes);

  select count(distinct (value->>'id')::uuid)
  into v_total_ids_json
  from jsonb_array_elements(p_participantes)
  where nullif(value->>'id', '') is not null;

  if v_total_json <> v_total_participantes
     or v_total_ids_json <> v_total_participantes
     or exists (
       select 1
       from jsonb_array_elements(p_participantes) entrada
       where not exists (
         select 1
         from public.clase_alumnos ca
         where ca.clase_id = p_clase_id
           and ca.id = (entrada.value->>'id')::uuid
       )
     ) then
    raise exception 'Los participantes han cambiado mientras se realizaba la accion. Recarga la Agenda e intentalo de nuevo.';
  end if;

  select
    coalesce(
      jsonb_object_agg(alumno_id::text, metodo)
        filter (where alumno_id is not null),
      '{}'::jsonb
    ),
    max(metodo) filter (where alumno_id is null)
  into
    v_metodos_anteriores,
    v_metodo_total_anterior
  from public.pagos
  where clase_id = p_clase_id;

  v_consumia_antes :=
    v_estado_anterior = 'realizada'
    or (v_estado_anterior = 'cancelada' and v_facturable_anterior = true);

  v_consumira_ahora :=
    p_estado = 'realizada'
    or (p_estado = 'cancelada' and p_facturable = true);

  -- IMPORTANTE:
  -- Un mismo bono_id consume una sola sesión por clase,
  -- independientemente del número de alumnos que compartan ese bono.
  if v_consumia_antes then
    select coalesce(jsonb_object_agg(bono_id::text, 1), '{}'::jsonb)
    into v_uso_anterior
    from (
      select distinct ca.bono_id
      from public.clase_alumnos ca
      where ca.clase_id = p_clase_id
        and ca.usa_bono = true
        and ca.bono_id is not null
    ) usos;
  end if;

  if v_consumira_ahora then
    select coalesce(jsonb_object_agg(bono_id::text, 1), '{}'::jsonb)
    into v_uso_nuevo
    from (
      select distinct
        nullif(entrada.value->>'bono_id', '')::uuid as bono_id
      from jsonb_array_elements(p_participantes) entrada
      where coalesce((entrada.value->>'usa_bono')::boolean, false) = true
        and nullif(entrada.value->>'bono_id', '') is not null
    ) usos;
  end if;

  for v_bono_key in
    select key
    from (
      select jsonb_object_keys(v_uso_anterior) as key
      union
      select jsonb_object_keys(v_uso_nuevo) as key
    ) claves
  loop
    v_anterior := coalesce((v_uso_anterior->>v_bono_key)::integer, 0);
    v_nuevo := coalesce((v_uso_nuevo->>v_bono_key)::integer, 0);
    v_diferencia := v_nuevo - v_anterior;

    if v_diferencia = 0 then
      continue;
    end if;

    select numero_clases, clases_restantes
    into v_numero_clases, v_restantes
    from public.bonos
    where id = v_bono_key::uuid
    for update;

    if not found then
      raise exception 'No se pudo localizar uno de los bonos.';
    end if;

    v_restantes_nuevas := v_restantes - v_diferencia;

    if v_restantes_nuevas < 0 then
      raise exception 'Uno de los bonos no tiene clases suficientes.';
    end if;

    v_restantes_nuevas := least(v_restantes_nuevas, v_numero_clases);

    update public.bonos
    set
      clases_restantes = v_restantes_nuevas,
      activo = v_restantes_nuevas > 0
    where id = v_bono_key::uuid;
  end loop;

  for v_item in
    select value
    from jsonb_array_elements(p_participantes)
  loop
    update public.clase_alumnos
    set
      importe = coalesce((v_item->>'importe')::numeric, 0),
      pagado = coalesce((v_item->>'pagado')::boolean, false),
      usa_bono = coalesce((v_item->>'usa_bono')::boolean, false),
      bono_id = case
        when coalesce((v_item->>'usa_bono')::boolean, false)
          then nullif(v_item->>'bono_id', '')::uuid
        else null
      end,
      asistio = coalesce((v_item->>'asistio')::boolean, true)
    where id = (v_item->>'id')::uuid
      and clase_id = p_clase_id;
  end loop;

  update public.clases
  set
    estado = p_estado,
    facturable = p_facturable,
    cobrada = p_cobrada,
    observaciones = nullif(p_observaciones, ''),
    motivo_cancelacion = case
      when p_estado = 'cancelada' then nullif(p_motivo_cancelacion, '')
      else null
    end
  where id = p_clase_id;

  delete from public.pagos
  where clase_id = p_clase_id;

  v_genera_cobro :=
    p_estado = 'realizada'
    or (p_estado = 'cancelada' and p_facturable = true);

  if v_genera_cobro and v_tipo <> 'club' then
    if v_modo_cobro = 'total' then
      select
        count(*),
        coalesce(bool_and(pagado), false)
      into v_num_normales, v_todos_pagados
      from public.clase_alumnos
      where clase_id = p_clase_id
        and usa_bono = false;

      insert into public.pagos (
        alumno_id,
        clase_id,
        importe,
        metodo,
        estado,
        fecha_pago,
        notas
      ) values (
        null,
        p_clase_id,
        coalesce(v_importe_total, 0),
        coalesce(nullif(p_metodo_pago_total, ''), v_metodo_total_anterior, 'efectivo'),
        case
          when v_num_normales > 0 and v_todos_pagados then 'pagado'
          else 'pendiente'
        end,
        v_fecha,
        case
          when p_estado = 'cancelada' then 'Clase completa cancelada facturable · actualizado desde Agenda'
          else 'Clase completa · actualizado desde Agenda'
        end
      );
    else
      for v_item in
        select jsonb_build_object(
          'alumno_id', ca.alumno_id,
          'importe', ca.importe,
          'pagado', ca.pagado
        )
        from public.clase_alumnos ca
        where ca.clase_id = p_clase_id
          and ca.usa_bono = false
      loop
        insert into public.pagos (
          alumno_id,
          clase_id,
          importe,
          metodo,
          estado,
          fecha_pago,
          notas
        ) values (
          (v_item->>'alumno_id')::uuid,
          p_clase_id,
          coalesce((v_item->>'importe')::numeric, 0),
          coalesce(
            nullif(p_metodos_pago->>(v_item->>'alumno_id'), ''),
            nullif(v_metodos_anteriores->>(v_item->>'alumno_id'), ''),
            'efectivo'
          ),
          case
            when coalesce((v_item->>'pagado')::boolean, false) then 'pagado'
            else 'pendiente'
          end,
          v_fecha,
          case
            when p_estado = 'cancelada' then 'Clase cancelada facturable · actualizado desde Agenda'
            else 'Actualizado desde Agenda'
          end
        );
      end loop;
    end if;
  end if;
end;
$function$

