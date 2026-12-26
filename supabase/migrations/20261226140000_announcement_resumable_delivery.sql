-- Resumable announcement email delivery. Emails with an attachment go out one at a time, which can
-- outlast a request, so progress is kept per recipient and a cron job finishes what the request did not.
-- Additive only. Apply before deploying the code that uses it.

alter table public.admin_announcements
    -- True only for announcements delivered from the queue. Older rows stay false and are never
    -- picked up, because they do not record who was already emailed.
    add column if not exists email_queue boolean not null default false,
    add column if not exists email_lease_until timestamptz,
    add column if not exists email_lease_holder uuid;

alter table public.admin_announcement_deliveries
    add column if not exists email_name text,
    add column if not exists email_first_attempt_at timestamptz,
    add column if not exists email_attempts integer not null default 0,
    add column if not exists email_error text;

create index if not exists admin_announcement_delivery_queue_idx
    on public.admin_announcement_deliveries(announcement_id, email_status);

create index if not exists admin_announcements_email_queue_idx
    on public.admin_announcements(created_at)
    where email_queue and delivery_status = 'sending';

create or replace function public.invoke_announcement_delivery()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_request_id bigint;
begin
  -- Nothing waiting: skip the HTTP call.
  if not exists (select 1 from public.admin_announcements where email_queue and delivery_status = 'sending') then
    return null;
  end if;

  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'beverly_wallet_maintenance_url';
  select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'beverly_cron_secret';
  if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
    raise exception 'Wallet maintenance Vault secrets are not configured';
  end if;

  select net.http_get(
    url := v_url || '?task=announcement-delivery',
    headers := jsonb_build_object('Accept', 'application/json', 'Authorization', 'Bearer ' || v_secret),
    timeout_milliseconds := 15000
  ) into v_request_id;
  return v_request_id;
end;
$$;

revoke all on function public.invoke_announcement_delivery() from public, anon, authenticated;

select cron.schedule('wallet-announcement-delivery', '* * * * *', $$select public.invoke_announcement_delivery()$$);

notify pgrst, 'reload schema';
