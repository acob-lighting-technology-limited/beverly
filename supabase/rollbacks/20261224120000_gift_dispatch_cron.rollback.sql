select cron.unschedule('wallet-gift-dispatch') where exists (select 1 from cron.job where jobname = 'wallet-gift-dispatch');
drop function if exists public.invoke_gift_dispatch();
drop function if exists public.release_gift_dispatch_lease(uuid, text);
drop function if exists public.try_acquire_gift_dispatch_lease(integer);
drop table if exists public.gift_dispatch_lease;
