alter table public.pue_appliance_sales
  add column contact_phone text check (contact_phone is null or contact_phone ~ '^\+[1-9][0-9]{7,14}$');

-- Keep contract contacts separate from the phone used for sign-in and recovery.
create function public.pue_sell_appliance_with_contact(
  p_appliance_id uuid, p_customer_id uuid, p_meter_id text, p_sale_type text,
  p_total_minor bigint, p_deposit_minor bigint, p_deposit_method text, p_actor uuid,
  p_term_months integer, p_first_due_on date, p_overdue_action text, p_grace_days integer,
  p_contact_phone text
) returns public.pue_appliance_sales
language plpgsql security invoker set search_path = public as $$
declare
  v_sale public.pue_appliance_sales;
begin
  v_sale := public.pue_sell_appliance(p_appliance_id, p_customer_id, p_meter_id, p_sale_type,
    p_total_minor, p_deposit_minor, p_deposit_method, p_actor, p_term_months, p_first_due_on,
    p_overdue_action, p_grace_days);
  update public.pue_appliance_sales set contact_phone = p_contact_phone
    where id = v_sale.id returning * into v_sale;
  return v_sale;
end $$;

revoke execute on function public.pue_sell_appliance_with_contact(uuid,uuid,text,text,bigint,bigint,text,uuid,integer,date,text,integer,text)
  from public, anon, authenticated;
grant execute on function public.pue_sell_appliance_with_contact(uuid,uuid,text,text,bigint,bigint,text,uuid,integer,date,text,integer,text)
  to service_role;
