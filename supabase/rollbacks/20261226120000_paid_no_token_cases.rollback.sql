select cron.unschedule('wallet-case-detection') where exists (select 1 from cron.job where jobname = 'wallet-case-detection');
drop function if exists public.invoke_case_detection();
drop table if exists public.operations_exception_events;
drop index if exists public.operations_exceptions_open_idx;
alter table public.operations_exceptions
  drop column if exists rule_id,
  drop column if exists station_id,
  drop column if exists money_at_risk_minor,
  drop column if exists recommended_action,
  drop column if exists last_seen_at,
  drop column if exists resolved_at,
  drop column if exists resolution,
  drop column if exists proof_ref,
  drop column if exists false_alarm;
