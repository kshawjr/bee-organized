-- migrations/network_unlocked_at.sql
--
-- NETWORK & NURTURE UNLOCK (Kevin, 2026-12-11): one date on each location that
-- says Network & Nurture is open there for everyone, whatever their role.
--
-- WHY A NEW DATE, NOT mailchimp_first_sync_at
--   The first-sync date is wiped on purpose by disconnect, reconnect and an
--   audience switch (lib/mailchimp-connection-write.ts), so the first-sync
--   confirmation is asked again. Kevin's rule is that Network, once open,
--   stays open: "if they change something with their Mailchimp, they can
--   still have access to the tab." This date is set at the same moment as
--   the first-sync date and is NEVER cleared by any code.
--
-- WHAT IT DOES
--   1. Adds one empty column: public.locations.network_unlocked_at (timestamptz).
--   2. Fills it ONCE from mailchimp_first_sync_at where that is already set.
--      Today that is Test Location alone (see the dry run).
--   No other column, table or row is touched. Nothing is sent anywhere.
--
-- SAFE TO RUN BEFORE OR AFTER THE CODE. Until it runs, the code reads the
-- first-sync date alone (a location that has finished still opens; it would
-- re-lock on disconnect, which is what this column stops).
--
-- DRY RUN FIRST: migrations/network_unlocked_at_dry_run.sql
-- UNDO:          migrations/network_unlocked_at_undo.sql
--
-- CHECK AFTER:
--   SELECT location_id, name, mailchimp_first_sync_at, network_unlocked_at
--   FROM public.locations
--   WHERE network_unlocked_at IS NOT NULL OR mailchimp_first_sync_at IS NOT NULL
--   ORDER BY name;
--   -- the same rows the dry run listed, both dates equal on each

BEGIN;

DO $guard$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = 'locations'
               AND column_name = 'network_unlocked_at') THEN
    RAISE EXCEPTION 'network_unlocked_at.sql has already been run (the column exists). Nothing was changed.';
  END IF;
END
$guard$;

ALTER TABLE public.locations
  ADD COLUMN network_unlocked_at timestamptz;

COMMENT ON COLUMN public.locations.network_unlocked_at IS
  'When Network & Nurture opened for everyone at this location: set with the first finished Mailchimp sync, never cleared (disconnect, reconnect and audience switches leave it alone). Kevin, 2026-12-11.';

UPDATE public.locations
   SET network_unlocked_at = mailchimp_first_sync_at
 WHERE mailchimp_first_sync_at IS NOT NULL
   AND network_unlocked_at IS NULL;

COMMIT;
