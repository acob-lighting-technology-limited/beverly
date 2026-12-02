drop index if exists public.oem_station_mappings_external_site_uidx;
alter table public.oem_station_mappings drop column if exists external_site_id;

notify pgrst, 'reload schema';
