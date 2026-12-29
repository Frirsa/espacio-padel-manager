-- Datos opcionales de facturación, separados del nombre y dirección de uso diario.
-- Las ubicaciones existentes conservan sus datos y las políticas de acceso actuales.
alter table public.ubicaciones
  add column if not exists razon_social text,
  add column if not exists direccion_fiscal text,
  add column if not exists nif_fiscal text;
