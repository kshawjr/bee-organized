-- migrations/mailchimp_live_sync.sql
--
-- ONE LIVE MAILCHIMP SYNC for every module (Kevin, 2026-11-29): clients,
-- Nurturing, and the Network & Partners list. A database trigger marks a
-- person "changed"; one worker (/api/cron/mailchimp-live, every 15 minutes)
-- sends Mailchimp only what differs from what was last sent
-- (lib/mailchimp-live.ts). It replaces the hourly adds and the hourly tag
-- refresh.
--
-- WHAT THIS CREATES
--   1. mailchimp_changes  — who changed. One row per record ('lead' | 'partner').
--      The worker deletes the row once Mailchimp has what it should, or keeps
--      it (with when to try again and since when it has been held) if not.
--   2. mailchimp_sent     — what Mailchimp was last sent, per audience and
--      address (one Mailchimp contact), and which Bee Hub records it came from.
--   3. mailchimp_mark()   — the one marker every trigger calls. It marks a
--      record only where it can matter: its location has Mailchimp sending on
--      and its set-up finished, OR it was sent to Mailchimp before (so a
--      transfer, a bin or a delete still reaches the old audience).
--   4. mailchimp_records_for() — every lead and partner at a location with one
--      of the given addresses (two records can share one Mailchimp contact).
--   5. The triggers — every table whose change can change what Mailchimp
--      shows (the list is at the bottom of this header).
--   6. THE SEED — every lead and partner at a location that can send today is
--      marked once, so the first run sends everyone who should be there (what
--      the hourly adds used to pick up). Dry run 2026-11-29: Test Location
--      only, 50 leads + 23 partners = 73 rows.
--
-- WHAT THE TRIGGERS WATCH (only these columns; anything else is ignored, so a
-- note, an address or a Slack change never marks anyone):
--   leads             insert, delete; email, first_name, last_name, name, phone,
--                     marketing_opt_out, marketing_unsubscribed_at,
--                     mailchimp_choice, is_junk, archived_at, location_uuid,
--                     location_id, paid_amount, project_type, source,
--                     created_at, import_source, jobber_request_id, jobber_job_id
--   engagements       insert, delete; client_id, stage, closed_at, closed_reason
--   jobs              insert, delete; lead_id, status, created_at
--   quotes            insert, delete; lead_id, status, sent_at, created_at
--   assessments       insert, delete; lead_id, status, completed_at, scheduled_at, created_at
--   service_requests  insert, delete; lead_id, requested_at, created_at
--   touchpoints       only rows labelled 'Webform resubmission' (insert, delete,
--                     lead_id, label, occurred_at)
--   lead_tags         insert, delete; lead_id, tag_lookup_id
--   lookups           label renamed, for category 'tags' (marks everyone carrying it)
--   partners          insert, delete; email, name, first_name, last_name,
--                     network_types, deleted_at, unsubscribed_at, location_id
--                     (the partner) and customer_lead_id, is_customer,
--                     deleted_at (the client it points at: a Network move)
--   partner_unsubscribes   insert, update, delete (that partner, and every
--                     partner with that address)
--   marketing_unsubscribes insert, update, delete (every lead with that address)
--
-- NOT WATCHED, on purpose: locations (turning sending on is the set-up's own
-- first send; turning it off stops the worker), invoices (they reach
-- Mailchimp only through leads.paid_amount, which is watched), every other
-- column of every table above.
--
-- RLS on, no policies: only the service role (the worker) reads or writes
-- these two tables. The functions are SECURITY DEFINER so a trigger fired by
-- an owner's own write can still mark the change.
--
-- Undo: migrations/mailchimp_live_sync_undo.sql. Dry run (reads only):
-- migrations/mailchimp_live_sync_dry_run.sql.

begin;

CREATE TABLE public.mailchimp_changes (
  kind         text NOT NULL CHECK (kind IN ('lead', 'partner')),
  record_id    uuid NOT NULL,
  changed_at   timestamptz NOT NULL DEFAULT now(),
  next_try_at  timestamptz NOT NULL DEFAULT now(),
  held_since   timestamptz,
  held_reason  text,
  tries        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, record_id)
);
CREATE INDEX mailchimp_changes_due ON public.mailchimp_changes (next_try_at);
ALTER TABLE public.mailchimp_changes ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.mailchimp_sent (
  location_id  uuid NOT NULL,
  list_id      text NOT NULL,
  email_key    text NOT NULL,
  records      text[] NOT NULL DEFAULT '{}',
  fname        text,
  lname        text,
  status       text NOT NULL CHECK (status IN ('subscribed', 'unsubscribed', 'archived', 'absent')),
  tags         text[] NOT NULL DEFAULT '{}',
  sent_at      timestamptz,            -- the last REAL send to this contact ("Last synced"); empty if never
  PRIMARY KEY (list_id, email_key)
);
CREATE INDEX mailchimp_sent_records ON public.mailchimp_sent USING gin (records);
CREATE INDEX mailchimp_sent_location ON public.mailchimp_sent (location_id);
ALTER TABLE public.mailchimp_sent ENABLE ROW LEVEL SECURITY;

create function public.mailchimp_mark(p_kind text, p_id uuid) returns void
  language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_loc uuid;
  v_ready boolean := false;
begin
  if p_id is null then return; end if;
  if p_kind = 'lead' then
    select location_uuid into v_loc from public.leads where id = p_id;
  else
    select location_id into v_loc from public.partners where id = p_id;
  end if;
  if v_loc is not null then
    select coalesce(mailchimp_sync_live, false) and mailchimp_first_sync_at is not null
      into v_ready from public.locations where id = v_loc;
  end if;
  if coalesce(v_ready, false)
     or exists (select 1 from public.mailchimp_sent where records @> array[p_kind || ':' || p_id::text]) then
    insert into public.mailchimp_changes (kind, record_id) values (p_kind, p_id)
    on conflict (kind, record_id) do update set changed_at = now(), next_try_at = now();
  end if;
end
$fn$;

create function public.mailchimp_records_for(p_location uuid, p_keys text[])
  returns table (kind text, record_id uuid)
  language sql stable security definer set search_path = public, pg_temp as $fn$
    select 'lead'::text, l.id from public.leads l
     where l.location_uuid = p_location and lower(trim(l.email)) = any (p_keys)
    union all
    select 'partner'::text, p.id from public.partners p
     where p.location_id = p_location and lower(trim(p.email)) = any (p_keys)
$fn$;

-- ── Trigger functions ─────────────────────────────────────────
-- The record itself (leads, partners).
create function public.mailchimp_trg_self() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if tg_op = 'DELETE' then
    perform public.mailchimp_mark(tg_argv[0], old.id);
    return old;
  end if;
  perform public.mailchimp_mark(tg_argv[0], new.id);
  return new;
end
$fn$;

-- A child row pointing at a lead: the column is tg_argv[0]. Both the old
-- and the new lead are marked (a row moved from one person to another).
create function public.mailchimp_trg_lead_ref() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_old uuid;
  v_new uuid;
begin
  if tg_op in ('UPDATE', 'DELETE') then v_old := nullif(to_jsonb(old) ->> tg_argv[0], '')::uuid; end if;
  if tg_op in ('UPDATE', 'INSERT') then v_new := nullif(to_jsonb(new) ->> tg_argv[0], '')::uuid; end if;
  perform public.mailchimp_mark('lead', v_old);
  if v_new is distinct from v_old then perform public.mailchimp_mark('lead', v_new); end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$fn$;

-- A tag renamed: everyone carrying it.
create function public.mailchimp_trg_tag_label() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  perform public.mailchimp_mark('lead', lt.lead_id) from public.lead_tags lt where lt.tag_lookup_id = new.id;
  return new;
end
$fn$;

-- A partner unsubscribe: that partner, and every partner with that address.
create function public.mailchimp_trg_partner_unsub() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  r record;
begin
  r := case when tg_op = 'DELETE' then old else new end;
  perform public.mailchimp_mark('partner', r.partner_id);
  perform public.mailchimp_mark('partner', p.id) from public.partners p
    where r.email_normalized is not null and lower(trim(p.email)) = r.email_normalized;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$fn$;

-- The shared no-marketing list: every lead with that address.
create function public.mailchimp_trg_marketing_no() returns trigger
  language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  r record;
begin
  r := case when tg_op = 'DELETE' then old else new end;
  perform public.mailchimp_mark('lead', l.id) from public.leads l
    where r.email_normalized is not null and lower(trim(l.email)) = r.email_normalized;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$fn$;

-- ── The triggers ──────────────────────────────────────────────
create trigger mailchimp_live_leads_ins after insert or delete on public.leads
  for each row execute function public.mailchimp_trg_self('lead');
create trigger mailchimp_live_leads_upd after update on public.leads
  for each row when (
    row(old.email, old.first_name, old.last_name, old.name, old.phone, old.marketing_opt_out,
        old.marketing_unsubscribed_at, old.mailchimp_choice, old.is_junk, old.archived_at,
        old.location_uuid, old.location_id, old.paid_amount, old.project_type, old.source,
        old.created_at, old.import_source, old.jobber_request_id, old.jobber_job_id)
    is distinct from
    row(new.email, new.first_name, new.last_name, new.name, new.phone, new.marketing_opt_out,
        new.marketing_unsubscribed_at, new.mailchimp_choice, new.is_junk, new.archived_at,
        new.location_uuid, new.location_id, new.paid_amount, new.project_type, new.source,
        new.created_at, new.import_source, new.jobber_request_id, new.jobber_job_id))
  execute function public.mailchimp_trg_self('lead');

create trigger mailchimp_live_engagements_ins after insert or delete on public.engagements
  for each row execute function public.mailchimp_trg_lead_ref('client_id');
create trigger mailchimp_live_engagements_upd after update on public.engagements
  for each row when (row(old.client_id, old.stage, old.closed_at, old.closed_reason)
    is distinct from row(new.client_id, new.stage, new.closed_at, new.closed_reason))
  execute function public.mailchimp_trg_lead_ref('client_id');

create trigger mailchimp_live_jobs_ins after insert or delete on public.jobs
  for each row execute function public.mailchimp_trg_lead_ref('lead_id');
create trigger mailchimp_live_jobs_upd after update on public.jobs
  for each row when (row(old.lead_id, old.status, old.created_at) is distinct from row(new.lead_id, new.status, new.created_at))
  execute function public.mailchimp_trg_lead_ref('lead_id');

create trigger mailchimp_live_quotes_ins after insert or delete on public.quotes
  for each row execute function public.mailchimp_trg_lead_ref('lead_id');
create trigger mailchimp_live_quotes_upd after update on public.quotes
  for each row when (row(old.lead_id, old.status, old.sent_at, old.created_at) is distinct from row(new.lead_id, new.status, new.sent_at, new.created_at))
  execute function public.mailchimp_trg_lead_ref('lead_id');

create trigger mailchimp_live_assessments_ins after insert or delete on public.assessments
  for each row execute function public.mailchimp_trg_lead_ref('lead_id');
create trigger mailchimp_live_assessments_upd after update on public.assessments
  for each row when (row(old.lead_id, old.status, old.completed_at, old.scheduled_at, old.created_at)
    is distinct from row(new.lead_id, new.status, new.completed_at, new.scheduled_at, new.created_at))
  execute function public.mailchimp_trg_lead_ref('lead_id');

create trigger mailchimp_live_service_requests_ins after insert or delete on public.service_requests
  for each row execute function public.mailchimp_trg_lead_ref('lead_id');
create trigger mailchimp_live_service_requests_upd after update on public.service_requests
  for each row when (row(old.lead_id, old.requested_at, old.created_at) is distinct from row(new.lead_id, new.requested_at, new.created_at))
  execute function public.mailchimp_trg_lead_ref('lead_id');

create trigger mailchimp_live_touchpoints_ins after insert on public.touchpoints
  for each row when (new.label = 'Webform resubmission')
  execute function public.mailchimp_trg_lead_ref('lead_id');
create trigger mailchimp_live_touchpoints_del after delete on public.touchpoints
  for each row when (old.label = 'Webform resubmission')
  execute function public.mailchimp_trg_lead_ref('lead_id');
create trigger mailchimp_live_touchpoints_upd after update on public.touchpoints
  for each row when ((old.label = 'Webform resubmission' or new.label = 'Webform resubmission')
    and row(old.lead_id, old.label, old.occurred_at) is distinct from row(new.lead_id, new.label, new.occurred_at))
  execute function public.mailchimp_trg_lead_ref('lead_id');

create trigger mailchimp_live_lead_tags_ins after insert or delete on public.lead_tags
  for each row execute function public.mailchimp_trg_lead_ref('lead_id');
create trigger mailchimp_live_lead_tags_upd after update on public.lead_tags
  for each row when (row(old.lead_id, old.tag_lookup_id) is distinct from row(new.lead_id, new.tag_lookup_id))
  execute function public.mailchimp_trg_lead_ref('lead_id');

create trigger mailchimp_live_lookups_label after update on public.lookups
  for each row when (new.category = 'tags' and old.label is distinct from new.label)
  execute function public.mailchimp_trg_tag_label();

create trigger mailchimp_live_partners_ins after insert or delete on public.partners
  for each row execute function public.mailchimp_trg_self('partner');
create trigger mailchimp_live_partners_upd after update on public.partners
  for each row when (row(old.email, old.name, old.first_name, old.last_name, old.network_types,
                         old.deleted_at, old.unsubscribed_at, old.location_id)
    is distinct from row(new.email, new.name, new.first_name, new.last_name, new.network_types,
                         new.deleted_at, new.unsubscribed_at, new.location_id))
  execute function public.mailchimp_trg_self('partner');
-- A Network move: the client the partner record points at.
create trigger mailchimp_live_partners_client_ins after insert or delete on public.partners
  for each row execute function public.mailchimp_trg_lead_ref('customer_lead_id');
create trigger mailchimp_live_partners_client_upd after update on public.partners
  for each row when (row(old.customer_lead_id, old.is_customer, old.deleted_at)
    is distinct from row(new.customer_lead_id, new.is_customer, new.deleted_at))
  execute function public.mailchimp_trg_lead_ref('customer_lead_id');

create trigger mailchimp_live_partner_unsubscribes after insert or update or delete on public.partner_unsubscribes
  for each row execute function public.mailchimp_trg_partner_unsub();

create trigger mailchimp_live_marketing_unsubscribes after insert or update or delete on public.marketing_unsubscribes
  for each row execute function public.mailchimp_trg_marketing_no();

-- ── The seed ──────────────────────────────────────────────────
insert into public.mailchimp_changes (kind, record_id)
select 'lead', l.id from public.leads l
  join public.locations loc on loc.id = l.location_uuid
 where loc.mailchimp_sync_live and loc.mailchimp_first_sync_at is not null
union all
select 'partner', p.id from public.partners p
  join public.locations loc on loc.id = p.location_id
 where loc.mailchimp_sync_live and loc.mailchimp_first_sync_at is not null
on conflict do nothing;

commit;

-- Expect: no error; then
--   select kind, count(*) from mailchimp_changes group by 1;
-- lead 50, partner 23 (Test Location, 2026-11-29 dry run).
