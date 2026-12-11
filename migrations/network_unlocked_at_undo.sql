-- migrations/network_unlocked_at_undo.sql
--
-- UNDO for migrations/network_unlocked_at.sql.
--
-- Drops the date. Whatever it held is lost. After this the code falls back
-- to mailchimp_first_sync_at alone: a location that still has its first-sync
-- date stays open; one that disconnected since goes back to the grey for
-- owners, managers and read-only seats. Super admins and corporate are not
-- affected. Nothing is sent anywhere.
--
-- CHECK AFTER:
--   SELECT count(*) FROM information_schema.columns
--   WHERE table_schema = 'public' AND table_name = 'locations'
--     AND column_name = 'network_unlocked_at';
--   -- 0

BEGIN;

ALTER TABLE public.locations
  DROP COLUMN IF EXISTS network_unlocked_at;

COMMIT;
