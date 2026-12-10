-- migrations/partner_unsubscribe_from_mailchimp.sql
--
-- FL-136 (Kevin, 2026-12-10): an unsubscribe in Mailchimp must stop Bee Hub's
-- PARTNER emails too. Today it cannot be recorded: partner_unsubscribes.source
-- and partners.unsubscribe_source accept only 'link' (the partner pressed
-- Bee Hub's link) and 'owner' (someone at the location marked them).
-- partner_send_block_reason — the one check every partner send makes — reads
-- those two stores and nothing else, so it never sees a Mailchimp "no".
--
-- WHAT THIS DOES
--   1. Allows a third source, 'mailchimp', on both stores (the three rules
--      that name the sources). A Mailchimp row is like a 'link' row: the
--      person's own choice — never reversed by Bee Hub, no token, no marker.
--   2. partner_unsubscribe_from_mailchimp(p_email, p_location): the ONLY way
--      to write one. For every live partner at that location with that
--      address, not already unsubscribed: the history row, the contact's
--      three columns, and their partner sequences stopped as 'unsubscribed'
--      (exactly as the link does). Returns how many contacts it marked; 0 if
--      none, or all already were. Safe to call again.
--   3. partner_reverse_unsubscribe refuses a Mailchimp mark the same way it
--      refuses a partner's own link ('partner_unsubscribed_themselves').
--      Nothing else in it changes.
--
-- partner_send_block_reason is NOT changed: a 'mailchimp' mark sets
-- partners.unsubscribed_at and writes a partner_unsubscribes row, which it
-- already reads (in that order).
--
-- Nothing is written to any partner by this migration. Undo:
-- migrations/partner_unsubscribe_from_mailchimp_undo.sql (refuses once a
-- Mailchimp mark exists). Dry run (reads only):
-- migrations/partner_unsubscribe_from_mailchimp_dry_run.sql.

BEGIN;

ALTER TABLE public.partners DROP CONSTRAINT partners_unsubscribe_source_check;
ALTER TABLE public.partners ADD CONSTRAINT partners_unsubscribe_source_check
  CHECK (unsubscribe_source IS NULL OR unsubscribe_source IN ('link', 'owner', 'mailchimp'));

ALTER TABLE public.partner_unsubscribes DROP CONSTRAINT partner_unsubscribes_source_check;
ALTER TABLE public.partner_unsubscribes ADD CONSTRAINT partner_unsubscribes_source_check
  CHECK (source IN ('link', 'owner', 'mailchimp'));

ALTER TABLE public.partner_unsubscribes DROP CONSTRAINT partner_unsubscribes_kind_check;
ALTER TABLE public.partner_unsubscribes ADD CONSTRAINT partner_unsubscribes_kind_check
  CHECK (((source = 'link') AND (marked_by IS NULL) AND (reversed_at IS NULL) AND (reversed_by IS NULL))
      OR ((source = 'owner') AND (token IS NULL) AND ((reversed_at IS NULL) = (reversed_by IS NULL)))
      OR ((source = 'mailchimp') AND (token IS NULL) AND (marked_by IS NULL) AND (reversed_at IS NULL) AND (reversed_by IS NULL)));

CREATE FUNCTION public.partner_unsubscribe_from_mailchimp(p_email text, p_location uuid) RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  DECLARE
    v_email  text := nullif(lower(btrim(p_email)), '');
    v_now    timestamptz := now();
    v_marked integer := 0;
    v_p      public.partners%ROWTYPE;
  BEGIN
    IF v_email IS NULL OR p_location IS NULL THEN RETURN 0; END IF;
    FOR v_p IN
      SELECT * FROM public.partners
       WHERE location_id = p_location AND deleted_at IS NULL
         AND lower(btrim(email)) = v_email AND unsubscribed_at IS NULL
       FOR UPDATE
    LOOP
      INSERT INTO public.partner_unsubscribes (partner_id, location_id, email_normalized, source, unsubscribed_at)
      VALUES (v_p.id, v_p.location_id, v_email, 'mailchimp', v_now);
      UPDATE public.partners
         SET unsubscribed_at = v_now, unsubscribe_source = 'mailchimp', unsubscribed_by = NULL, updated_at = v_now
       WHERE id = v_p.id;
      v_marked := v_marked + 1;
    END LOOP;
    IF v_marked > 0 THEN
      UPDATE public.partner_drip_progress d
         SET status = 'unsubscribed', stopped_at = coalesce(d.stopped_at, v_now), stopped_reason = 'unsubscribed'
       WHERE (d.status = 'active' OR (d.status = 'stopped' AND d.stopped_reason = 'owner_unsubscribed'))
         AND d.partner_id IN (SELECT o.id FROM public.partners o
                               WHERE o.location_id = p_location AND lower(btrim(o.email)) = v_email);
    END IF;
    RETURN v_marked;
  END
  $fn$;

CREATE OR REPLACE FUNCTION public.partner_reverse_unsubscribe(p_partner_id uuid, p_by uuid)
  RETURNS TABLE (outcome text, still_blocked text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = public, pg_temp
  AS $fn$
  DECLARE
    v_partner public.partners%ROWTYPE;
    v_now     timestamptz := now();
  BEGIN
    IF NOT EXISTS (SELECT 1 FROM public.hub_users h WHERE h.id = p_by AND h.role = 'super_admin') THEN
      RETURN QUERY SELECT 'not_super_admin'::text, NULL::text; RETURN;
    END IF;
    SELECT * INTO v_partner FROM public.partners WHERE id = p_partner_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN QUERY SELECT 'not_found'::text, NULL::text; RETURN;
    END IF;
    IF v_partner.unsubscribe_source IS NULL THEN
      RETURN QUERY SELECT 'not_unsubscribed'::text, public.partner_send_block_reason(p_partner_id); RETURN;
    END IF;
    IF v_partner.unsubscribe_source IN ('link', 'mailchimp') THEN
      RETURN QUERY SELECT 'partner_unsubscribed_themselves'::text, 'unsubscribed'::text; RETURN;
    END IF;
    UPDATE public.partner_unsubscribes
       SET reversed_at = v_now, reversed_by = p_by
     WHERE partner_id = p_partner_id AND source = 'owner' AND reversed_at IS NULL;
    UPDATE public.partners
       SET unsubscribed_at = NULL, unsubscribe_source = NULL, unsubscribed_by = NULL, updated_at = v_now
     WHERE id = p_partner_id;
    RETURN QUERY SELECT 'reversed'::text, public.partner_send_block_reason(p_partner_id);
  END
  $fn$;

REVOKE ALL ON FUNCTION public.partner_unsubscribe_from_mailchimp(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.partner_unsubscribe_from_mailchimp(text, uuid) TO service_role;

COMMIT;

-- Expect: no error. Then
--   select pg_get_constraintdef(oid) from pg_constraint where conname = 'partner_unsubscribes_source_check';
-- shows 'mailchimp', and no partner has changed:
--   select count(*) from partners where unsubscribe_source = 'mailchimp';   -- 0
