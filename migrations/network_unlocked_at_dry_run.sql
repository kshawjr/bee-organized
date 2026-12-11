-- migrations/network_unlocked_at_dry_run.sql
--
-- READ ONLY. Run before migrations/network_unlocked_at.sql. Changes nothing.
--
-- 1. Has the column already been added? Expect 0.
SELECT count(*) AS column_exists
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'locations'
  AND column_name = 'network_unlocked_at';

-- 2. The rows the fill will touch, and the date each one gets.
--    Expect one row today: loc_test / Test Location.
SELECT location_id, name, mailchimp_first_sync_at AS network_unlocked_at_will_be
FROM public.locations
WHERE mailchimp_first_sync_at IS NOT NULL
ORDER BY name;
