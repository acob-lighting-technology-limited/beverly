alter table public.admin_announcements
    add column if not exists email_style text not null default 'classic',
    add column if not exists attachment_placement text;

alter table public.admin_announcements
    drop constraint if exists admin_announcements_email_style_chk;

alter table public.admin_announcements
    add constraint admin_announcements_email_style_chk
    check (email_style in ('classic', 'editorial', 'celebration', 'bulletin'));

alter table public.admin_announcements
    drop constraint if exists admin_announcements_attachment_placement_chk;

alter table public.admin_announcements
    add constraint admin_announcements_attachment_placement_chk
    check (attachment_placement is null or attachment_placement in ('top', 'bottom', 'attachment'));

notify pgrst, 'reload schema';
