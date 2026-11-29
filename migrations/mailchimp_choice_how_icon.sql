-- migrations/mailchimp_choice_how_icon.sql
-- Kevin runs this; agents never do. Written 2026-11-28 (night), NOT RUN.
--
-- The Mailchimp icon on a person (the only Mailchimp control) writes
-- leads.mailchimp_choice = 'out' with mailchimp_choice_how = 'icon'. The
-- check from nurture_and_mailchimp_choices.sql only allows
-- 'send_to_jobber', 'closed_lost', 'auto_close', 'nurturing_add', so a grey
-- from the person's own icon is refused until this runs. Nothing else
-- changes: no column, no data. Undo: mailchimp_choice_how_icon_undo.sql.
BEGIN;
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'leads_mailchimp_choice_how_value') THEN
    RAISE EXCEPTION 'leads_mailchimp_choice_how_value is missing: nurture_and_mailchimp_choices.sql has not run. Nothing was changed.';
  END IF;
  IF pg_get_constraintdef((SELECT oid FROM pg_constraint WHERE conname = 'leads_mailchimp_choice_how_value')) LIKE '%''icon''%' THEN
    RAISE EXCEPTION 'mailchimp_choice_how_icon.sql has already been run. Nothing was changed.';
  END IF;
END
$guard$;
ALTER TABLE public.leads DROP CONSTRAINT leads_mailchimp_choice_how_value;
ALTER TABLE public.leads ADD CONSTRAINT leads_mailchimp_choice_how_value
  CHECK (mailchimp_choice_how IS NULL OR mailchimp_choice_how IN ('send_to_jobber', 'closed_lost', 'auto_close', 'nurturing_add', 'icon'));
COMMIT;
