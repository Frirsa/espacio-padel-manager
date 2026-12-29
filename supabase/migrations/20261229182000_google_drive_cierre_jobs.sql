-- Private monthly-close metadata. No changes to classes, payments, Calendar or existing reports.
create table public.google_drive_cierre_config (
  usuario_id uuid primary key references auth.users(id) on delete cascade,
  titular jsonb not null check (jsonb_typeof(titular)='object'),
  siguiente_numero integer not null default 591 check (siguiente_numero between 591 and 100000),
  inicio_mes date not null default '2026-10-01' check (extract(day from inicio_mes)=1),
  cron_hash text unique check (cron_hash is null or cron_hash ~ '^[0-9a-f]{64}$'),
  activo boolean not null default false
);
create table public.google_drive_cierre_ejecuciones (
  usuario_id uuid not null references public.google_drive_cierre_config(usuario_id) on delete cascade,
  mes date not null check(extract(day from mes)=1),
  estado text not null check(estado in ('preparando','pendiente','completo')),
  lease uuid not null,
  bloqueado_hasta timestamptz not null,
  plan jsonb,
  detalle jsonb,
  completado_en timestamptz,
  primary key(usuario_id,mes)
);
alter table public.google_drive_cierre_config enable row level security;
alter table public.google_drive_cierre_ejecuciones enable row level security;
revoke all on public.google_drive_cierre_config,public.google_drive_cierre_ejecuciones from public,anon,authenticated;

-- The one narrow RPC is usable by the authenticated owner or the dedicated
-- scheduler credential. This installation is single-owner; fail closed if
-- that assumption becomes false, rather than read someone else's classes.
create function public.google_drive_cierre_job(
  operacion text, periodo date, secreto_hash text default null,
  lease_id uuid default null, payload jsonb default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  uid uuid;
  cfg public.google_drive_cierre_config%rowtype;
  job public.google_drive_cierre_ejecuciones%rowtype;
  conexion public.google_drive_cierre_conexiones%rowtype;
  fecha_limite date := date_trunc('month',now() at time zone 'Europe/Madrid')::date;
  month_classes jsonb;
  month_bonos jsonb;
  serial_count integer;
  prev_month date;
begin
  if (select count(*) from auth.users) <> 1 then
    raise exception 'La instalación requiere revisar el aislamiento de cuentas.';
  end if;
  if auth.uid() is not null then
    uid := auth.uid();
    select * into cfg from public.google_drive_cierre_config where usuario_id=uid for update;
  elsif secreto_hash is not null and length(secreto_hash)=64 then
    select * into cfg from public.google_drive_cierre_config where cron_hash=secreto_hash and activo for update;
    uid:=cfg.usuario_id;
  end if;
  if cfg.usuario_id is null or uid is null then raise exception 'Cierre no configurado o acceso no autorizado.'; end if;
  if operacion='activar' then
    if auth.uid() is null or secreto_hash is null or secreto_hash !~ '^[0-9a-f]{64}$' then raise exception 'Activación no autorizada.'; end if;
    if not exists(select 1 from public.google_drive_cierre_ejecuciones where usuario_id=uid and mes='2026-10-01' and estado='completo')
      or not exists(select 1 from public.google_drive_cierre_ejecuciones where usuario_id=uid and mes='2026-11-01' and estado='completo') then
      raise exception 'Completa y verifica primero octubre y noviembre.';
    end if;
    update public.google_drive_cierre_config set cron_hash=secreto_hash,activo=true where usuario_id=uid;
    return jsonb_build_object('activo',true);
  elsif operacion='desactivar' then
    if auth.uid() is null then raise exception 'Desactivación no autorizada.'; end if;
    update public.google_drive_cierre_config set cron_hash=null,activo=false where usuario_id=uid;
    return jsonb_build_object('activo',false);
  end if;
  if operacion='estado' then
    return jsonb_build_object('activo',cfg.activo,'siguiente_numero',cfg.siguiente_numero,
      'cierres',coalesce((select jsonb_agg(jsonb_build_object('mes',to_char(mes,'YYYY-MM'),'estado',estado,'detalle',detalle) order by mes)
      from public.google_drive_cierre_ejecuciones where usuario_id=uid),'[]'::jsonb));
  end if;
  if periodo is null or periodo<cfg.inicio_mes or periodo>=fecha_limite or extract(day from periodo)<>1 then
    raise exception 'Periodo fuera del cierre permitido.';
  end if;
  select * into conexion from public.google_drive_cierre_conexiones where usuario_id=uid;
  if conexion.usuario_id is null then raise exception 'Google Drive no conectado.'; end if;
  select * into job from public.google_drive_cierre_ejecuciones where usuario_id=uid and mes=periodo for update;
  if operacion='iniciar' then
    if job.estado='completo' then return jsonb_build_object('completo',true,'detalle',job.detalle); end if;
    prev_month:=(periodo-interval '1 month')::date;
    if periodo>cfg.inicio_mes and not exists(select 1 from public.google_drive_cierre_ejecuciones where usuario_id=uid and mes=prev_month and estado='completo') then
      raise exception 'Hay un mes anterior pendiente de archivar.';
    end if;
    if job.estado='preparando' and job.bloqueado_hasta>now() then raise exception 'Cierre en curso; espera antes de repetir.'; end if;
    if lease_id is null then raise exception 'Identificador de ejecución necesario.'; end if;
    insert into public.google_drive_cierre_ejecuciones(usuario_id,mes,estado,lease,bloqueado_hasta)
      values(uid,periodo,'preparando',lease_id,now()+interval '10 minutes')
      on conflict(usuario_id,mes) do update set estado='preparando',lease=excluded.lease,bloqueado_hasta=excluded.bloqueado_hasta
      returning * into job;
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',c.id,'fecha',c.fecha,'hora_inicio',c.hora_inicio,'duracion_minutos',c.duracion_minutos,
      'tipo',c.tipo,'estado',c.estado,'facturable',c.facturable,'cobrada',c.cobrada,'importe_club',c.importe_club,
      'coste_pista',c.coste_pista,'coste_pista_cancelacion',c.coste_pista_cancelacion,'ingreso_extra',c.ingreso_extra,
      'modo_cobro',c.modo_cobro,'importe_total',c.importe_total,'nombre_grupo_libre',c.nombre_grupo_libre,
      'concepto_clase',c.concepto_clase,'ingreso_extra_concepto',c.ingreso_extra_concepto,'numero_participantes',c.numero_participantes,
      'pista_nombre',c.pista_nombre,'monitor_nombre',c.monitor_nombre,'coste_monitor',c.coste_monitor,'monitor_pagado',c.monitor_pagado,
      'fecha_pago_monitor',c.fecha_pago_monitor,'metodo_pago_monitor',c.metodo_pago_monitor,'ubicacion_id',c.ubicacion_id,
      'ubicaciones',case when u.id is null then null else jsonb_build_object('nombre',u.nombre,'tipo',u.tipo,
        'es_club_referencia',u.es_club_referencia,'razon_social',u.razon_social,'direccion_fiscal',u.direccion_fiscal,'nif_fiscal',u.nif_fiscal) end,
      'clase_alumnos',coalesce((select jsonb_agg(jsonb_build_object('alumno_id',ca.alumno_id,'importe',ca.importe,'usa_bono',ca.usa_bono,
        'bono_id',ca.bono_id,'alumnos',case when al.id is null then null else jsonb_build_object('nombre',al.nombre,'apellidos',al.apellidos) end)
        order by ca.created_at,ca.id) from public.clase_alumnos ca left join public.alumnos al on al.id=ca.alumno_id where ca.clase_id=c.id),'[]'::jsonb)
      ) order by c.fecha,c.hora_inicio,c.id),'[]'::jsonb) into month_classes
      from public.clases c left join public.ubicaciones u on u.id=c.ubicacion_id
      where c.fecha>=periodo and c.fecha<periodo+interval '1 month';
    select coalesce(jsonb_agg(jsonb_build_object('id',b.id,'importe_pagado',b.importe_pagado,'ajustes_clase',b.ajustes_clase,'numero_clases',b.numero_clases) order by b.id),'[]'::jsonb) into month_bonos
      from public.bonos b where exists (select 1 from public.clase_alumnos ca join public.clases c on c.id=ca.clase_id
      where ca.bono_id=b.id and ca.usa_bono and c.fecha>=periodo and c.fecha<periodo+interval '1 month');
    return jsonb_build_object('completo',false,'clases',month_classes,'bonos',month_bonos,'titular',cfg.titular,
      'siguiente_numero',cfg.siguiente_numero,'plan',job.plan,'usuario_id',uid,'refresh_cifrado',conexion.refresh_cifrado,'carpetas',conexion.carpetas);
  end if;
  if job.usuario_id is null or lease_id is null or job.lease<>lease_id or job.estado<>'preparando' or job.bloqueado_hasta<now() then
    raise exception 'Ejecución no vigente.';
  end if;
  if operacion='plan' then
    if job.plan is not null then
      if job.plan<>payload then raise exception 'El cierre ya tiene un plan diferente.'; end if;
      return job.plan;
    end if;
    if jsonb_typeof(payload->'archivos')<>'array' or jsonb_typeof(payload->'carpetas')<>'object' then raise exception 'Plan inválido.'; end if;
    serial_count:= (select count(*) from jsonb_array_elements(payload->'archivos') a where a->>'numero' is not null);
    if serial_count > 100 or (payload->>'inicio_numero')::integer <> cfg.siguiente_numero then raise exception 'Serie no válida.'; end if;
    update public.google_drive_cierre_config set siguiente_numero=siguiente_numero+serial_count where usuario_id=uid;
    update public.google_drive_cierre_ejecuciones set plan=payload where usuario_id=uid and mes=periodo;
    return payload;
  elsif operacion='carpetas' then
    -- Server already verifies each folder's exact name/parent.
    if job.plan is null or jsonb_typeof(payload)<>'object' then raise exception 'Plan no disponible.'; end if;
    if exists(select 1 from jsonb_each_text(conexion.carpetas) p where payload ? p.key and payload->>p.key<>p.value) then raise exception 'No se puede cambiar una carpeta vinculada.'; end if;
    update public.google_drive_cierre_conexiones set carpetas=conexion.carpetas||payload,actualizado_en=now() where usuario_id=uid;
    return jsonb_build_object('ok',true);
  elsif operacion='completar' then
    if job.plan is null or jsonb_typeof(payload)<>'object' then raise exception 'Plan no disponible.'; end if;
    update public.google_drive_cierre_ejecuciones set estado='completo',detalle=payload,completado_en=now() where usuario_id=uid and mes=periodo;
    return payload;
  elsif operacion='pendiente' then
    update public.google_drive_cierre_ejecuciones set estado='pendiente',detalle=payload where usuario_id=uid and mes=periodo;
    return jsonb_build_object('ok',true);
  end if;
  raise exception 'Operación de cierre no válida.';
end $$;
revoke all on function public.google_drive_cierre_job(text,date,text,uuid,jsonb) from public;
grant execute on function public.google_drive_cierre_job(text,date,text,uuid,jsonb) to authenticated,anon;
