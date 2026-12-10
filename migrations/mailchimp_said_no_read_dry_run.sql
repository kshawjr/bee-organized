-- migrations/mailchimp_said_no_read_dry_run.sql
-- Read only. What migrations/mailchimp_said_no_read.sql would change.
-- 1. The two columns: expect 0 rows today (not there yet).
select column_name from information_schema.columns
 where table_schema = 'public' and table_name = 'locations'
   and column_name in ('mailchimp_said_no_read_at', 'mailchimp_said_no_read_list');
-- 2. Rows on locations: the migration writes none; all start empty.
select count(*) as locations_rows,
       count(*) filter (where mailchimp_connected) as connected,
       count(*) filter (where mailchimp_first_sync_at is not null) as first_sync_finished
  from public.locations;
