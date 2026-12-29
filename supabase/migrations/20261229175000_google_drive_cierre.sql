-- Conexión independiente de Calendar. Solo ciphertext; el secreto de cifrado
-- permanece en Vercel. El usuario autenticado solo accede a su propia fila.
create table public.google_drive_cierre_conexiones (
  usuario_id uuid primary key references auth.users(id) on delete cascade,
  refresh_cifrado text not null check (length(refresh_cifrado) between 40 and 16384),
  carpetas jsonb not null default '{}'::jsonb check (jsonb_typeof(carpetas)='object'),
  creado_en timestamptz not null default now(),
  actualizado_en timestamptz not null default now()
);
alter table public.google_drive_cierre_conexiones enable row level security;
revoke all on public.google_drive_cierre_conexiones from public, anon, authenticated;
grant select,insert,update,delete on public.google_drive_cierre_conexiones to authenticated;
create policy "Drive cierre propietario select" on public.google_drive_cierre_conexiones for select to authenticated using ((select auth.uid())=usuario_id);
create policy "Drive cierre propietario insert" on public.google_drive_cierre_conexiones for insert to authenticated with check ((select auth.uid())=usuario_id);
create policy "Drive cierre propietario update" on public.google_drive_cierre_conexiones for update to authenticated using ((select auth.uid())=usuario_id) with check ((select auth.uid())=usuario_id);
create policy "Drive cierre propietario delete" on public.google_drive_cierre_conexiones for delete to authenticated using ((select auth.uid())=usuario_id);
