-- migrations/partner_unsubscribe_from_mailchimp_dry_run.sql — READS ONLY.
-- 1. The three rules as they are now (expect exactly these three, without 'mailchimp').
select conrelid::regclass::text t, conname, pg_get_constraintdef(oid) def from pg_constraint
 where conname in ('partners_unsubscribe_source_check', 'partner_unsubscribes_source_check', 'partner_unsubscribes_kind_check') order by 2;
-- 2. The new function does not exist yet (expect 0).
select count(*) from pg_proc where proname = 'partner_unsubscribe_from_mailchimp';
-- 3. Nothing would change for any partner: the migration writes no rows.
--    Partner unsubscribes today, by source (for the record).
select source, count(*) from partner_unsubscribes group by 1;
select unsubscribe_source, count(*) from partners where unsubscribe_source is not null group by 1;
