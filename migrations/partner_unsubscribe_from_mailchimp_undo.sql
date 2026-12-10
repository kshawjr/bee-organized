-- migrations/partner_unsubscribe_from_mailchimp_undo.sql
-- Undo of partner_unsubscribe_from_mailchimp.sql. REFUSES if any Mailchimp
-- mark exists: those are people who said no, and the old rules would not
-- allow them (they would have to be lost to go back). Otherwise puts the
-- three rules and partner_reverse_unsubscribe back exactly as they were, and
-- drops the new function.
BEGIN;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.partner_unsubscribes WHERE source = 'mailchimp')
     OR EXISTS (SELECT 1 FROM public.partners WHERE unsubscribe_source = 'mailchimp') THEN
    RAISE EXCEPTION 'Mailchimp unsubscribes exist; refusing to undo (they would be lost)';
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.partner_unsubscribe_from_mailchimp(text, uuid);
ALTER TABLE public.partners DROP CONSTRAINT partners_unsubscribe_source_check;
ALTER TABLE public.partners ADD CONSTRAINT partners_unsubscribe_source_check
  CHECK (unsubscribe_source IS NULL OR unsubscribe_source IN ('link', 'owner'));
ALTER TABLE public.partner_unsubscribes DROP CONSTRAINT partner_unsubscribes_source_check;
ALTER TABLE public.partner_unsubscribes ADD CONSTRAINT partner_unsubscribes_source_check
  CHECK (source IN ('link', 'owner'));
ALTER TABLE public.partner_unsubscribes DROP CONSTRAINT partner_unsubscribes_kind_check;
ALTER TABLE public.partner_unsubscribes ADD CONSTRAINT partner_unsubscribes_kind_check
  CHECK (((source = 'link') AND (marked_by IS NULL) AND (reversed_at IS NULL) AND (reversed_by IS NULL))
      OR ((source = 'owner') AND (token IS NULL) AND ((reversed_at IS NULL) = (reversed_by IS NULL))));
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
    IF v_partner.unsubscribe_source = 'link' THEN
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
COMMIT;
