-- migrations/mailchimp_choice_how_icon_undo.sql — undoes mailchimp_choice_how_icon.sql.
-- Refuses while any row still says 'icon' (the old check would reject it).
BEGIN;
DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM public.leads WHERE mailchimp_choice_how = 'icon') THEN
    RAISE EXCEPTION 'Some people were greyed from their icon (mailchimp_choice_how = icon). Nothing was changed.';
  END IF;
END
$guard$;
ALTER TABLE public.leads DROP CONSTRAINT leads_mailchimp_choice_how_value;
ALTER TABLE public.leads ADD CONSTRAINT leads_mailchimp_choice_how_value
  CHECK (mailchimp_choice_how IS NULL OR mailchimp_choice_how IN ('send_to_jobber', 'closed_lost', 'auto_close', 'nurturing_add'));
COMMIT;
