-- migrations/mailchimp_said_no_read_undo.sql
-- Undoes migrations/mailchimp_said_no_read.sql: drops the two columns.
-- Afterwards every first sync is held again ("still reading"), because the
-- code can no longer read or save them. Nothing else changes; the
-- no-marketing and refused lists the reads filled are kept.

alter table public.locations
  drop column if exists mailchimp_said_no_read_at,
  drop column if exists mailchimp_said_no_read_list;
