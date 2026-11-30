-- migrations/mailchimp_live_sync_undo.sql
-- Undo of mailchimp_live_sync.sql: the triggers, the functions and the two
-- tables go. Nothing in leads or partners was changed by the migration, so
-- nothing there needs putting back. What was already sent to Mailchimp stays
-- in Mailchimp (the record of it, mailchimp_sent, goes with the table).
begin;
drop trigger if exists mailchimp_live_leads_ins on public.leads;
drop trigger if exists mailchimp_live_leads_upd on public.leads;
drop trigger if exists mailchimp_live_engagements_ins on public.engagements;
drop trigger if exists mailchimp_live_engagements_upd on public.engagements;
drop trigger if exists mailchimp_live_jobs_ins on public.jobs;
drop trigger if exists mailchimp_live_jobs_upd on public.jobs;
drop trigger if exists mailchimp_live_quotes_ins on public.quotes;
drop trigger if exists mailchimp_live_quotes_upd on public.quotes;
drop trigger if exists mailchimp_live_assessments_ins on public.assessments;
drop trigger if exists mailchimp_live_assessments_upd on public.assessments;
drop trigger if exists mailchimp_live_service_requests_ins on public.service_requests;
drop trigger if exists mailchimp_live_service_requests_upd on public.service_requests;
drop trigger if exists mailchimp_live_touchpoints_ins on public.touchpoints;
drop trigger if exists mailchimp_live_touchpoints_del on public.touchpoints;
drop trigger if exists mailchimp_live_touchpoints_upd on public.touchpoints;
drop trigger if exists mailchimp_live_lead_tags_ins on public.lead_tags;
drop trigger if exists mailchimp_live_lead_tags_upd on public.lead_tags;
drop trigger if exists mailchimp_live_lookups_label on public.lookups;
drop trigger if exists mailchimp_live_partners_ins on public.partners;
drop trigger if exists mailchimp_live_partners_upd on public.partners;
drop trigger if exists mailchimp_live_partners_client_ins on public.partners;
drop trigger if exists mailchimp_live_partners_client_upd on public.partners;
drop trigger if exists mailchimp_live_partner_unsubscribes on public.partner_unsubscribes;
drop trigger if exists mailchimp_live_marketing_unsubscribes on public.marketing_unsubscribes;
drop function if exists public.mailchimp_trg_self();
drop function if exists public.mailchimp_trg_lead_ref();
drop function if exists public.mailchimp_trg_tag_label();
drop function if exists public.mailchimp_trg_partner_unsub();
drop function if exists public.mailchimp_trg_marketing_no();
drop function if exists public.mailchimp_records_for(uuid, text[]);
drop function if exists public.mailchimp_mark(text, uuid);
drop table if exists public.mailchimp_changes;
drop table if exists public.mailchimp_sent;
commit;
