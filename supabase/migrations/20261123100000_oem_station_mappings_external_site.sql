-- Map an OEM's own site identifier (e.g. a SparkMeter site UUID) to the Beverly station, per OEM.
-- Replaces the SPARKMETER_SITE_TO_STATION_MAP constant in api/reference.js so a second OEM resolves
-- its own sites without code changes. The column is nullable: Calinmeter stations carry no external site id.
-- RLS and grants on oem_station_mappings are unchanged (service role only).
alter table public.oem_station_mappings
  add column if not exists external_site_id text
    check (external_site_id is null or btrim(external_site_id) <> '');

-- One external site maps to exactly one station within an OEM (case-insensitive).
create unique index if not exists oem_station_mappings_external_site_uidx
  on public.oem_station_mappings (oem_id, lower(external_site_id))
  where external_site_id is not null;

-- Backfill the eight known SparkMeter sites onto EXISTING mapping rows only. No rows are inserted,
-- and nothing changes if a station row or the sparkmeter OEM is absent.
update public.oem_station_mappings m
set external_site_id = v.site_id
from (values
  ('OTU-COSTAIN', '0619f73f-922d-4ddd-afe5-901c2ae771f7'),
  ('ADEBAYO',     '3a1bb0d2-4521-4f24-bab9-8426d4827480'),
  ('OLOYAN',      '655ace31-6683-4521-b8ed-fcb7b32b287c'),
  ('SULE',        '5c2114b8-9d56-42c1-92de-6180dada42a1'),
  ('ADEWALE',     '31454d1f-6cf7-49d2-9567-eb506079ca60'),
  ('MILE-13',     'a790a744-ee49-4a3f-8995-7843439f4c6f'),
  ('AJEGUNLE',    'ca0e1988-41c8-4298-a229-1ec1c2f19585'),
  ('ONIPANU',     'e99e124f-c0a2-4f71-b659-4cf3f7b36cba')
) as v(station_id, site_id)
where m.station_id = v.station_id
  and m.external_site_id is null
  and m.oem_id = (select id from public.oem_manufacturers where slug = 'sparkmeter');

notify pgrst, 'reload schema';
