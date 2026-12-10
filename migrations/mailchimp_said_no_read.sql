-- migrations/mailchimp_said_no_read.sql
--
-- FL-136 FOLLOW-UP (Kevin, 2026-12-10): THE FULL READ OF OLD UNSUBSCRIBES.
-- Two empty columns on public.locations that record that a location's
-- current Mailchimp audience has had its once-per-connection full read of
-- every unsubscribed and cleaned contact (lib/mailchimp-said-no.ts,
-- readSaidNoHistory). Until it has, that location's FIRST sync is held.
--
-- WHAT IT ADDS (nothing else)
--   mailchimp_said_no_read_at    — when the finished full read STARTED.
--                                  Empty = not read.
--   mailchimp_said_no_read_list  — the audience id that read covered.
-- Done = read_list is the chosen audience AND read_at is not older than
-- mailchimp_connected_at. So choosing another audience, or connecting again,
-- makes it not done without anything clearing these columns.
--
-- WRITES NO ROWS. Every location starts not read, which is the truth today.
-- No other column, table, rule, function or sending switch is touched.
-- Nothing is sent to Mailchimp.
--
-- SAFE TO RUN BEFORE OR AFTER THE CODE. Until it runs, the code cannot read
-- or save these columns, so every first sync is held with the owner's
-- "still reading" words (fail closed). Nothing already set up is affected:
-- the hold is for first syncs only.
--
-- UNDO: migrations/mailchimp_said_no_read_undo.sql
-- DRY RUN: migrations/mailchimp_said_no_read_dry_run.sql
--
-- CHECK AFTER:
--   SELECT column_name, data_type, is_nullable, column_default
--   FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'locations'
--     AND column_name IN ('mailchimp_said_no_read_at', 'mailchimp_said_no_read_list')
--   ORDER BY column_name;
--   -- two rows: (text | timestamp with time zone), YES, (no default)

ALTER TABLE public.locations
  ADD COLUMN mailchimp_said_no_read_at timestamptz,
  ADD COLUMN mailchimp_said_no_read_list text;

comment on column public.locations.mailchimp_said_no_read_at is
  'When the finished full read of this audience''s unsubscribed and cleaned contacts started (lib/mailchimp-said-no.ts). Empty = not read; the first sync is held.';
comment on column public.locations.mailchimp_said_no_read_list is
  'The Mailchimp audience id the full read of unsubscribed and cleaned contacts covered.';
