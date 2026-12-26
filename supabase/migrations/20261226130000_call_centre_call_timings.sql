begin;
alter table call_centre.calls
  add column if not exists menu_done_at  timestamptz,
  add column if not exists queued_at     timestamptz,
  add column if not exists queue_left_at timestamptz,
  add column if not exists rang_at       timestamptz,
  add column if not exists connected_at  timestamptz;
commit;
