-- Beverly PUE VAT for appliance and bike sales.
--
-- Separate from the vending VAT policy: PUE has its own on/off switch and rate, and each appliance
-- type and bike says whether VAT is not charged, already inside the price, or added on top.
--
-- A sale's total_minor is always what the customer pays. When the sale is recorded, the VAT inside that
-- total is frozen onto the sale, so later changes to the rate or an item never rewrite history.
-- Sales that already exist keep VAT mode 'none'. VAT ships switched off.

insert into public.pue_settings (key, value) values
  ('vat_enabled', 'false'::jsonb),
  ('vat_rate_basis_points', '750'::jsonb)
on conflict (key) do nothing;

alter table public.pue_appliance_types add column if not exists vat_mode text not null default 'none'
  check (vat_mode in ('none', 'inclusive', 'exclusive'));
alter table public.pue_bikes add column if not exists vat_mode text not null default 'none'
  check (vat_mode in ('none', 'inclusive', 'exclusive'));

alter table public.pue_appliance_sales
  add column if not exists vat_mode text not null default 'none' check (vat_mode in ('none', 'inclusive', 'exclusive')),
  add column if not exists vat_rate_basis_points integer not null default 0 check (vat_rate_basis_points between 0 and 10000),
  add column if not exists vat_minor bigint not null default 0 check (vat_minor >= 0);
alter table public.pue_bike_assignments
  add column if not exists vat_mode text not null default 'none' check (vat_mode in ('none', 'inclusive', 'exclusive')),
  add column if not exists vat_rate_basis_points integer not null default 0 check (vat_rate_basis_points between 0 and 10000),
  add column if not exists vat_minor bigint not null default 0 check (vat_minor >= 0);

create or replace function public.pue_apply_sale_vat() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_enabled boolean;
  v_rate integer;
  v_mode text;
begin
  select coalesce((select value = 'true'::jsonb from public.pue_settings where key = 'vat_enabled'), false) into v_enabled;
  select coalesce((select (value #>> '{}')::integer from public.pue_settings where key = 'vat_rate_basis_points'), 0) into v_rate;
  if tg_table_name = 'pue_appliance_sales' then
    select t.vat_mode into v_mode from public.pue_appliances a
      join public.pue_appliance_types t on t.id = a.type_id where a.id = new.appliance_id;
  else
    select b.vat_mode into v_mode from public.pue_bikes b where b.id = new.bike_id;
  end if;

  if v_enabled and v_rate > 0 and coalesce(v_mode, 'none') <> 'none' then
    new.vat_mode := v_mode;
    new.vat_rate_basis_points := v_rate;
    new.vat_minor := round(new.total_minor::numeric * v_rate / (10000 + v_rate));
  else
    new.vat_mode := 'none';
    new.vat_rate_basis_points := 0;
    new.vat_minor := 0;
  end if;
  return new;
end $$;

create or replace function public.pue_keep_sale_vat() returns trigger
language plpgsql set search_path = public as $$
begin
  if (new.vat_mode, new.vat_rate_basis_points, new.vat_minor)
     is distinct from (old.vat_mode, old.vat_rate_basis_points, old.vat_minor) then
    raise exception 'vat_locked' using errcode = '22023';
  end if;
  return new;
end $$;

revoke all on function public.pue_apply_sale_vat() from public, anon, authenticated;
revoke all on function public.pue_keep_sale_vat() from public, anon, authenticated;

drop trigger if exists pue_appliance_sales_apply_vat on public.pue_appliance_sales;
create trigger pue_appliance_sales_apply_vat before insert on public.pue_appliance_sales
  for each row execute function public.pue_apply_sale_vat();
drop trigger if exists pue_appliance_sales_keep_vat on public.pue_appliance_sales;
create trigger pue_appliance_sales_keep_vat before update on public.pue_appliance_sales
  for each row execute function public.pue_keep_sale_vat();
drop trigger if exists pue_bike_assignments_apply_vat on public.pue_bike_assignments;
create trigger pue_bike_assignments_apply_vat before insert on public.pue_bike_assignments
  for each row execute function public.pue_apply_sale_vat();
drop trigger if exists pue_bike_assignments_keep_vat on public.pue_bike_assignments;
create trigger pue_bike_assignments_keep_vat before update on public.pue_bike_assignments
  for each row execute function public.pue_keep_sale_vat();

notify pgrst, 'reload schema';
