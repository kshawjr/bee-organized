-- migrations/mailchimp_live_sync_dry_run.sql
-- READS ONLY. What mailchimp_live_sync.sql would do, before it runs.
-- 1. Nothing it creates exists yet (expect 0 rows each).
select 'table' what, table_name name from information_schema.tables
 where table_schema = 'public' and table_name in ('mailchimp_changes', 'mailchimp_sent')
union all
select 'function', routine_name from information_schema.routines
 where routine_schema = 'public' and routine_name in ('mailchimp_mark', 'mailchimp_records_for', 'mailchimp_trg_self',
   'mailchimp_trg_lead_ref', 'mailchimp_trg_tag_label', 'mailchimp_trg_partner_unsub', 'mailchimp_trg_marketing_no')
union all
select 'trigger', trigger_name from information_schema.triggers
 where trigger_schema = 'public' and trigger_name like 'mailchimp\_live\_%' escape '\';

-- 2. Every column the triggers name exists (expect missing = 0).
with want(tbl, col) as (values
  ('leads','email'),('leads','first_name'),('leads','last_name'),('leads','name'),('leads','phone'),
  ('leads','marketing_opt_out'),('leads','marketing_unsubscribed_at'),('leads','mailchimp_choice'),
  ('leads','is_junk'),('leads','archived_at'),('leads','location_uuid'),('leads','location_id'),
  ('leads','paid_amount'),('leads','project_type'),('leads','source'),('leads','created_at'),
  ('leads','import_source'),('leads','jobber_request_id'),('leads','jobber_job_id'),
  ('engagements','client_id'),('engagements','stage'),('engagements','closed_at'),('engagements','closed_reason'),
  ('jobs','lead_id'),('jobs','status'),('jobs','created_at'),
  ('quotes','lead_id'),('quotes','status'),('quotes','sent_at'),('quotes','created_at'),
  ('assessments','lead_id'),('assessments','status'),('assessments','completed_at'),('assessments','scheduled_at'),('assessments','created_at'),
  ('service_requests','lead_id'),('service_requests','requested_at'),('service_requests','created_at'),
  ('touchpoints','lead_id'),('touchpoints','label'),('touchpoints','occurred_at'),
  ('lead_tags','lead_id'),('lead_tags','tag_lookup_id'),('lookups','label'),('lookups','category'),
  ('partners','email'),('partners','name'),('partners','first_name'),('partners','last_name'),
  ('partners','network_types'),('partners','deleted_at'),('partners','unsubscribed_at'),('partners','location_id'),
  ('partners','customer_lead_id'),('partners','is_customer'),
  ('partner_unsubscribes','partner_id'),('partner_unsubscribes','email_normalized'),
  ('marketing_unsubscribes','email_normalized'),
  ('locations','mailchimp_sync_live'),('locations','mailchimp_first_sync_at'))
select count(*) filter (where c.column_name is null) missing, count(*) named
  from want w left join information_schema.columns c
    on c.table_schema = 'public' and c.table_name = w.tbl and c.column_name = w.col;

-- 3. The seed: who would be marked, per location (expect Test Location only).
select loc.name, 'lead' kind, count(*) from public.leads l join public.locations loc on loc.id = l.location_uuid
 where loc.mailchimp_sync_live and loc.mailchimp_first_sync_at is not null group by 1
union all
select loc.name, 'partner', count(*) from public.partners p join public.locations loc on loc.id = p.location_id
 where loc.mailchimp_sync_live and loc.mailchimp_first_sync_at is not null group by 1;
