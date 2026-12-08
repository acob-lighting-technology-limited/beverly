-- Production has no always-on worker, so the appliance jobs must be scheduled here like the
-- wallet jobs: sale/payment notices every 5 minutes, the overdue sweep daily at 07:15 Lagos.
create or replace function public.invoke_wallet_maintenance(p_task text)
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
    if p_task not in (
        'holds', 'payments', 'funding-credits', 'stuck-purchases', 'remote-send',
        'reconciliation', 'settlement', 'fraud-baseline',
        'refund-expiry', 'webhook-retention',
        'appliance-notices', 'appliance-overdue'
    ) then
        raise exception 'Unknown wallet maintenance task';
    end if;

    select decrypted_secret into v_url
    from vault.decrypted_secrets
    where name = 'beverly_wallet_maintenance_url';
    select decrypted_secret into v_secret
    from vault.decrypted_secrets
    where name = 'beverly_cron_secret';
    if coalesce(v_url, '') = '' or coalesce(v_secret, '') = '' then
        raise exception 'Wallet maintenance Vault secrets are not configured';
    end if;

    select net.http_get(
        url := v_url || '?task=' || p_task,
        headers := jsonb_build_object(
            'Accept', 'application/json',
            'Authorization', 'Bearer ' || v_secret
        ),
        timeout_milliseconds := 15000
    ) into v_request_id;
    return v_request_id;
end;
$$;

revoke all on function public.invoke_wallet_maintenance(text)
from public, anon, authenticated;

-- cron.schedule replaces a job that already has the same name.
select cron.schedule('wallet-appliance-notices', '4-59/5 * * * *', $$select public.invoke_wallet_maintenance('appliance-notices')$$);
select cron.schedule('wallet-appliance-overdue', '15 6 * * *', $$select public.invoke_wallet_maintenance('appliance-overdue')$$);
