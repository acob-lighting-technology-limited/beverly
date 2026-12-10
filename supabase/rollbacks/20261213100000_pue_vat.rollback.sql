-- Rolls back 20261213100000_pue_vat.sql. Destroys the VAT recorded on sales; export it first.
-- Roll the backend back too: it reads these columns.
drop trigger if exists pue_appliance_sales_apply_vat on public.pue_appliance_sales;
drop trigger if exists pue_appliance_sales_keep_vat on public.pue_appliance_sales;
drop trigger if exists pue_bike_assignments_apply_vat on public.pue_bike_assignments;
drop trigger if exists pue_bike_assignments_keep_vat on public.pue_bike_assignments;
drop function if exists public.pue_apply_sale_vat();
drop function if exists public.pue_keep_sale_vat();
alter table public.pue_appliance_sales drop column if exists vat_mode, drop column if exists vat_rate_basis_points, drop column if exists vat_minor;
alter table public.pue_bike_assignments drop column if exists vat_mode, drop column if exists vat_rate_basis_points, drop column if exists vat_minor;
alter table public.pue_appliance_types drop column if exists vat_mode;
alter table public.pue_bikes drop column if exists vat_mode;
delete from public.pue_settings where key in ('vat_enabled', 'vat_rate_basis_points');
notify pgrst, 'reload schema';
