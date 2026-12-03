-- Contract transitions and customer notices share the same transaction.
create table if not exists public.pue_appliance_sale_events (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.pue_appliance_sales(id),
  kind text not null check (kind in ('created','payment','completed','cancelled','repossessed','resumed')),
  payment_id uuid references public.pue_appliance_payments(id),
  actor_id uuid,
  reason text,
  created_at timestamptz not null default now(),
  notified_at timestamptz
);
alter table public.pue_appliance_sale_events enable row level security;
create policy pue_appliance_sale_events_deny_clients on public.pue_appliance_sale_events
  for all to anon, authenticated using (false) with check (false);
revoke all on public.pue_appliance_sale_events from public, anon, authenticated;
grant select, insert, update on public.pue_appliance_sale_events to service_role;
create index if not exists pue_appliance_sale_events_sale_idx on public.pue_appliance_sale_events(sale_id,created_at desc);
create index if not exists pue_appliance_sale_events_pending_idx on public.pue_appliance_sale_events(created_at) where notified_at is null;

create function public.pue_log_appliance_sale_change()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    insert into public.pue_appliance_sale_events(sale_id,kind,actor_id) values(new.id,'created',new.created_by);
  elsif old.status is distinct from new.status and new.status in ('completed','cancelled','repossessed') then
    if new.status <> 'completed' and exists (
      select 1 from public.pue_appliance_paystack_attempts
      where sale_id = new.id and status in ('initialized','needs_review')
    ) then raise exception 'checkout_pending' using errcode = 'P0002'; end if;
    insert into public.pue_appliance_sale_events(sale_id,kind) values(new.id,new.status);
  end if;
  return new;
end $$;

create function public.pue_log_appliance_payment()
returns trigger language plpgsql security invoker set search_path = public as $$
begin
  insert into public.pue_appliance_sale_events(sale_id,kind,payment_id,actor_id)
    values(new.sale_id,'payment',new.id,new.recorded_by);
  return new;
end $$;

create function public.pue_resume_appliance_sale(p_sale_id uuid,p_reason text,p_actor uuid)
returns public.pue_appliance_sales
language plpgsql security invoker set search_path = public as $$
declare
  v_sale public.pue_appliance_sales;
  v_status text;
begin
  if p_reason is null or length(btrim(p_reason)) not between 3 and 200 then
    raise exception 'reason_required' using errcode = '22023';
  end if;
  select * into v_sale from public.pue_appliance_sales where id = p_sale_id for update;
  if not found then raise exception 'sale_not_found' using errcode = 'P0002'; end if;
  if v_sale.status <> 'cancelled' then raise exception 'sale_not_resumable' using errcode = 'P0002'; end if;
  select status into v_status from public.pue_appliances where id = v_sale.appliance_id for update;
  if v_status is distinct from 'in_stock' or exists (
    select 1 from public.pue_appliance_sales other where other.appliance_id = v_sale.appliance_id
      and other.id <> v_sale.id and other.created_at >= v_sale.ended_at
  ) then raise exception 'appliance_not_available' using errcode = 'P0002'; end if;
  if not exists (
    select 1 from public.pue_management_account_meters() m
    where m.customer_id = v_sale.customer_id and m.meter_id = v_sale.meter_id
  ) then raise exception 'meter_not_on_customer' using errcode = 'P0002'; end if;
  if exists (select 1 from public.pue_appliance_paystack_attempts where sale_id = p_sale_id and status in ('initialized','needs_review'))
    then raise exception 'checkout_pending' using errcode = 'P0002'; end if;

  update public.pue_appliance_sales set status = 'active', ended_at = null
    where id = p_sale_id returning * into v_sale;
  update public.pue_appliances set status = 'sold' where id = v_sale.appliance_id;
  insert into public.pue_appliance_sale_events(sale_id,kind,actor_id,reason) values(p_sale_id,'resumed',p_actor,btrim(p_reason));
  return v_sale;
end $$;

revoke execute on function public.pue_log_appliance_sale_change() from public, anon, authenticated;
revoke execute on function public.pue_log_appliance_payment() from public, anon, authenticated;
revoke execute on function public.pue_resume_appliance_sale(uuid,text,uuid) from public, anon, authenticated;
grant execute on function public.pue_log_appliance_sale_change() to service_role;
grant execute on function public.pue_log_appliance_payment() to service_role;
grant execute on function public.pue_resume_appliance_sale(uuid,text,uuid) to service_role;
create trigger pue_log_appliance_sale_change after insert or update of status on public.pue_appliance_sales
  for each row execute function public.pue_log_appliance_sale_change();
create trigger pue_log_appliance_payment after insert on public.pue_appliance_payments
  for each row execute function public.pue_log_appliance_payment();
