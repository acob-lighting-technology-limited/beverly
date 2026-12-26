begin;
alter table call_centre.contacts
  add column if not exists sms_marketing_opt_in boolean not null default false,
  add column if not exists sms_opt_in_at timestamptz;
commit;
