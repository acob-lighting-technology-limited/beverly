-- Rolls back 20261222120000_gift_campaigns.sql.
-- Drops every gift campaign table, trigger and function. This DELETES all campaign, recipient and event
-- history, including the audit trail of gifts already delivered. Export the post-campaign report first.
-- The backend gift routes must be rolled back too, or they fail on the missing tables.

drop function if exists public.claim_gift_recipients(uuid, integer, boolean);

drop table if exists public.gift_campaign_tokens;
drop table if exists public.gift_campaign_events;
drop table if exists public.gift_campaign_recipients;
drop table if exists public.gift_campaigns;

drop function if exists private.gift_campaign_events_immutable();
drop function if exists private.gift_recipients_frozen_after_approval();
drop function if exists private.gift_campaigns_approval_guard();

notify pgrst, 'reload schema';
