-- ============================================================================
-- Migration 083: Social Comments, Public Replies, Reconciliation Audit & Rules
--
-- Tables:
--   1. social_comments                 — Multi-tenant IG & FB comments, per-attribute
--                                        event ordering, tombstones, conflict queue,
--                                        and atomic private-reply claim/lease state
--   2. social_comment_replies          — Public replies (merchant / Sellora / sync)
--                                        with composite tenant FK enforcement
--   3. social_comment_reconciliations  — Append-only audit trail for private-reply
--                                        reconciliation decisions
--   4. comment_automation_rules        — Per-merchant comment automation (disabled
--                                        by default)
--
-- Security Model:
--   - Explicit REVOKE ALL from PUBLIC, anon, authenticated across all 4 tables.
--   - Explicit GRANT SELECT only to authenticated (filtered by tenant RLS).
--   - Explicit GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE to service_role.
--   - ALL writes occur via authenticated server-side API routes (service_role)
--     after server-side tenant & role verification.
--   - DB-level triggers & CHECK constraints enforce terminal deletion, active
--     PII/content nulling, strict metadata = '{}' on deleted rows, private-reply
--     claim/lease invariants, and audit immutability even against service_role.
--   - Zero SECURITY DEFINER functions introduced.
--
-- Rollback (if ever needed):
--   DROP TRIGGER IF EXISTS trg_social_comment_reconciliations_immutable ON social_comment_reconciliations;
--   DROP TRIGGER IF EXISTS trg_social_comments_deletion_invariants ON social_comments;
--   DROP TRIGGER IF EXISTS update_social_comments_updated_at ON social_comments;
--   DROP TRIGGER IF EXISTS update_social_comment_replies_updated_at ON social_comment_replies;
--   DROP TRIGGER IF EXISTS update_comment_automation_rules_updated_at ON comment_automation_rules;
--   DROP FUNCTION IF EXISTS prevent_social_comment_reconciliations_mutation();
--   DROP FUNCTION IF EXISTS enforce_social_comment_deletion_invariants();
--   DROP TABLE IF EXISTS social_comment_reconciliations CASCADE;
--   DROP TABLE IF EXISTS social_comment_replies CASCADE;
--   DROP TABLE IF EXISTS comment_automation_rules CASCADE;
--   DROP TABLE IF EXISTS social_comments CASCADE;
--   NOTIFY pgrst, 'reload schema';
-- ============================================================================

-- 1. Social Comments (Instagram & Facebook Page)
CREATE TABLE IF NOT EXISTS social_comments (
  id                              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel                         TEXT NOT NULL CHECK (channel IN ('instagram', 'facebook')),
  connected_account_id            TEXT NOT NULL,
  external_comment_id             TEXT NOT NULL,
  external_media_id               TEXT,
  external_post_id                TEXT,
  external_parent_comment_id      TEXT,

  -- Author & content (actively nulled on deletion/tombstone via trigger + CHECK)
  external_author_id              TEXT,
  author_username                 TEXT,
  author_name                     TEXT,
  text                            TEXT,
  is_from_business                BOOLEAN NOT NULL DEFAULT FALSE,

  -- Independent mutable attributes + irreversible terminal deletion & tombstones
  -- Semantics:
  --   is_deleted = TRUE   : terminal state for ANY deleted comment (existed first OR remove-before-add)
  --   is_tombstone = TRUE : subset of is_deleted = TRUE synthesized from a remove-before-add event
  is_hidden                       BOOLEAN NOT NULL DEFAULT FALSE,
  is_deleted                      BOOLEAN NOT NULL DEFAULT FALSE,
  is_tombstone                    BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_at                      TIMESTAMPTZ,

  -- Per-attribute event ordering (Unix epoch seconds from Meta entry.time)
  text_event_time                 BIGINT NOT NULL DEFAULT 0,
  text_event_fingerprint          TEXT,
  text_conflict_unresolved        BOOLEAN NOT NULL DEFAULT FALSE,
  hidden_event_time               BIGINT NOT NULL DEFAULT 0,
  hidden_event_fingerprint        TEXT,
  hidden_conflict_unresolved      BOOLEAN NOT NULL DEFAULT FALSE,

  -- Conflict reconciliation queue (processed by cron-job.org endpoint; max 5 attempts)
  reconcile_status                TEXT NOT NULL DEFAULT 'none'
                                  CHECK (reconcile_status IN ('none', 'pending', 'in_progress', 'resolved', 'exhausted')),
  reconcile_attempts              INTEGER NOT NULL DEFAULT 0
                                  CHECK (reconcile_attempts >= 0 AND reconcile_attempts <= 5),
  next_reconcile_at               TIMESTAMPTZ,
  reconcile_locked_until          TIMESTAMPTZ,
  last_reconcile_attempt_at       TIMESTAMPTZ,
  last_reconcile_error            TEXT,

  -- Public reply state ONLY (zero overlap with private_reply_state)
  reply_status                    TEXT NOT NULL DEFAULT 'unanswered'
                                  CHECK (reply_status IN ('unanswered', 'replied', 'failed', 'ignored')),

  -- Atomic private-reply claim/lease state machine (single source of truth; no boolean)
  private_reply_state             TEXT NOT NULL DEFAULT 'not_sent'
                                  CHECK (private_reply_state IN ('not_sent', 'sending', 'sent', 'reconciliation_required')),
  private_reply_claimed_at        TIMESTAMPTZ,
  private_reply_lease_expires_at  TIMESTAMPTZ,
  private_reply_claim_token       UUID,
  private_reply_message_id        TEXT,
  private_reply_sent_at           TIMESTAMPTZ,
  private_reply_error             TEXT,

  -- AI classification & separated confidence scores (drafts nulled on delete)
  ai_classification               TEXT,
  ai_classification_confidence    NUMERIC(4,3)
                                  CHECK (ai_classification_confidence IS NULL OR (ai_classification_confidence >= 0 AND ai_classification_confidence <= 1)),
  ai_suggested_reply              TEXT,
  ai_reply_confidence             NUMERIC(4,3)
                                  CHECK (ai_reply_confidence IS NULL OR (ai_reply_confidence >= 0 AND ai_reply_confidence <= 1)),
  ai_suggested_private_reply      TEXT,
  automation_status               TEXT NOT NULL DEFAULT 'none'
                                  CHECK (automation_status IN ('none', 'pending_approval', 'auto_replied', 'escalated', 'skipped', 'failed')),

  -- Links & metadata (strictly '{}' when is_deleted = TRUE)
  linked_conversation_id          UUID REFERENCES conversations(id) ON DELETE SET NULL,
  delivery_error                  TEXT,
  comment_created_at              TIMESTAMPTZ,
  metadata                        JSONB NOT NULL DEFAULT '{}'::jsonb,
  retention_expires_at            TIMESTAMPTZ,
  created_at                      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                      TIMESTAMPTZ NOT NULL DEFAULT now(),

  -- Uniqueness (includes composite (id, account_id) for cross-tenant FK protection)
  CONSTRAINT uq_social_comments_account_channel_ext
    UNIQUE (account_id, channel, external_comment_id),

  CONSTRAINT uq_social_comments_id_account
    UNIQUE (id, account_id),

  -- Tombstone invariant
  CONSTRAINT chk_tombstone_implies_deleted
    CHECK (is_tombstone = FALSE OR is_deleted = TRUE),

  -- Reconciliation retry exhaustion invariant
  CONSTRAINT chk_reconcile_exhausted_attempts
    CHECK (reconcile_status <> 'exhausted' OR reconcile_attempts >= 5),

  -- Private-reply claim/lease & stale-worker fencing invariants
  CONSTRAINT chk_private_reply_sending_lease
    CHECK (
      (private_reply_state = 'sending'
        AND private_reply_claimed_at IS NOT NULL
        AND private_reply_lease_expires_at IS NOT NULL
        AND private_reply_lease_expires_at > private_reply_claimed_at
        AND private_reply_claim_token IS NOT NULL)
      OR
      (private_reply_state <> 'sending'
        AND private_reply_claim_token IS NULL
        AND private_reply_lease_expires_at IS NULL)
    ),

  CONSTRAINT chk_private_reply_sent_invariants
    CHECK (
      (private_reply_state <> 'sent' OR private_reply_sent_at IS NOT NULL)
      AND
      (private_reply_state <> 'not_sent' OR (private_reply_sent_at IS NULL AND private_reply_message_id IS NULL))
    ),

  -- Deleted-row PII & metadata invariant
  CONSTRAINT chk_deleted_clears_all_pii_and_content
    CHECK (
      is_deleted = FALSE
      OR (
        text IS NULL
        AND external_author_id IS NULL
        AND author_username IS NULL
        AND author_name IS NULL
        AND ai_suggested_reply IS NULL
        AND ai_suggested_private_reply IS NULL
        AND deleted_at IS NOT NULL
        AND metadata = '{}'::jsonb
      )
    )
);

CREATE INDEX IF NOT EXISTS idx_social_comments_inbox
  ON social_comments (account_id, channel, is_deleted, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_social_comments_status
  ON social_comments (account_id, reply_status, automation_status, created_at DESC)
  WHERE is_deleted = FALSE;

CREATE INDEX IF NOT EXISTS idx_social_comments_parent
  ON social_comments (account_id, channel, external_parent_comment_id)
  WHERE external_parent_comment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_social_comments_media
  ON social_comments (account_id, channel, external_media_id)
  WHERE external_media_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_social_comments_expired_leases
  ON social_comments (private_reply_lease_expires_at)
  WHERE private_reply_state = 'sending';

CREATE INDEX IF NOT EXISTS idx_social_comments_reconciliation
  ON social_comments (account_id, updated_at DESC)
  WHERE private_reply_state = 'reconciliation_required';

CREATE INDEX IF NOT EXISTS idx_social_comments_conflict_queue
  ON social_comments (next_reconcile_at)
  WHERE reconcile_status = 'pending' AND is_deleted = FALSE;

CREATE INDEX IF NOT EXISTS idx_social_comments_retention
  ON social_comments (retention_expires_at)
  WHERE retention_expires_at IS NOT NULL;

-- Deletion & Tombstone Enforcement Trigger (SECURITY INVOKER, safe search_path)
CREATE OR REPLACE FUNCTION enforce_social_comment_deletion_invariants()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  -- Terminal deletion: is_deleted can NEVER transition from TRUE to FALSE
  IF TG_OP = 'UPDATE' AND OLD.is_deleted = TRUE AND NEW.is_deleted = FALSE THEN
    RAISE EXCEPTION 'social_comments.is_deleted is terminal and cannot transition from TRUE to FALSE';
  END IF;

  -- Actively null content, author PII, AI drafts, and metadata on deleted/tombstone rows
  IF NEW.is_deleted = TRUE THEN
    NEW.text := NULL;
    NEW.external_author_id := NULL;
    NEW.author_username := NULL;
    NEW.author_name := NULL;
    NEW.ai_suggested_reply := NULL;
    NEW.ai_suggested_private_reply := NULL;
    NEW.deleted_at := COALESCE(
      CASE WHEN TG_OP = 'UPDATE' THEN OLD.deleted_at ELSE NULL END,
      NEW.deleted_at,
      now()
    );
    NEW.reconcile_status := 'none';
    NEW.next_reconcile_at := NULL;
    NEW.reconcile_locked_until := NULL;
    NEW.text_conflict_unresolved := FALSE;
    NEW.hidden_conflict_unresolved := FALSE;
    NEW.metadata := '{}'::jsonb;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_social_comments_deletion_invariants ON social_comments;
CREATE TRIGGER trg_social_comments_deletion_invariants
  BEFORE INSERT OR UPDATE ON social_comments
  FOR EACH ROW EXECUTE FUNCTION enforce_social_comment_deletion_invariants();

-- 2. Public Replies Table (Composite FK prevents cross-tenant reply attachment)
CREATE TABLE IF NOT EXISTS social_comment_replies (
  id                          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                  UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  comment_id                  UUID NOT NULL,
  channel                     TEXT NOT NULL CHECK (channel IN ('instagram', 'facebook')),
  external_reply_id           TEXT,
  external_parent_comment_id  TEXT NOT NULL,
  reply_source                TEXT NOT NULL
                              CHECK (reply_source IN ('merchant_manual', 'sellora_ai_approved', 'sellora_ai_auto', 'platform_sync')),
  actor_user_id               UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  text                        TEXT,
  delivery_status             TEXT NOT NULL DEFAULT 'pending'
                              CHECK (delivery_status IN ('pending', 'sent', 'failed', 'deleted')),
  delivery_error              TEXT,
  fbtrace_id                  TEXT,
  platform_response           JSONB NOT NULL DEFAULT '{}'::jsonb,
  sent_at                     TIMESTAMPTZ,
  created_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT fk_social_comment_replies_comment_tenant
    FOREIGN KEY (comment_id, account_id)
    REFERENCES social_comments(id, account_id)
    ON DELETE CASCADE,

  CONSTRAINT chk_reply_deleted_clears_text
    CHECK (delivery_status <> 'deleted' OR text IS NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_social_comment_replies_external
  ON social_comment_replies (account_id, channel, external_reply_id)
  WHERE external_reply_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_social_comment_replies_comment
  ON social_comment_replies (account_id, comment_id, created_at ASC);

-- 3. Append-Only Private-Reply Reconciliation Audit Trail
--    - comment_id uses ON DELETE SET NULL so audit history survives individual comment purge.
--    - account_id uses ON DELETE CASCADE so full tenant account deletion succeeds cleanly.
--    - actor_user_id stores the authenticated server-side user UUID without ON DELETE RESTRICT
--      so legitimate auth.users / full-account deletion is never blocked.
--    - No actor_name PII column.
CREATE TABLE IF NOT EXISTS social_comment_reconciliations (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id           UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  comment_id           UUID REFERENCES social_comments(id) ON DELETE SET NULL,
  channel              TEXT NOT NULL CHECK (channel IN ('instagram', 'facebook')),
  external_comment_id  TEXT NOT NULL,
  actor_user_id        UUID NOT NULL,
  action               TEXT NOT NULL CHECK (action IN ('mark_sent', 'mark_not_sent', 'remain_unresolved')),
  previous_state       TEXT NOT NULL CHECK (previous_state IN ('not_sent', 'sending', 'sent', 'reconciliation_required')),
  new_state            TEXT NOT NULL CHECK (new_state IN ('not_sent', 'sending', 'sent', 'reconciliation_required')),
  reason_code          TEXT NOT NULL CHECK (reason_code IN (
                         'meta_inbox_verified', 'customer_confirmed_receipt',
                         'meta_error_confirmed_non_delivery', 'unable_to_verify', 'other'
                       )),
  reason               TEXT NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  evidence             TEXT CHECK (evidence IS NULL OR char_length(evidence) <= 500),
  recovered_message_id TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_comment_reconciliations_lookup
  ON social_comment_reconciliations (account_id, comment_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_comment_reconciliations_ext
  ON social_comment_reconciliations (account_id, channel, external_comment_id, created_at DESC);

-- Audit Immutability Trigger (SECURITY INVOKER, safe search_path)
--   - Blocks all UPDATEs except FK ON DELETE SET NULL detaching comment_id when a comment is purged.
--   - Blocks all direct DELETEs while the owning account exists; permits full-account CASCADE delete.
CREATE OR REPLACE FUNCTION prevent_social_comment_reconciliations_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF OLD.comment_id IS NOT NULL
       AND NEW.comment_id IS NULL
       AND NEW.id = OLD.id
       AND NEW.account_id = OLD.account_id
       AND NEW.channel = OLD.channel
       AND NEW.external_comment_id = OLD.external_comment_id
       AND NEW.actor_user_id = OLD.actor_user_id
       AND NEW.action = OLD.action
       AND NEW.previous_state = OLD.previous_state
       AND NEW.new_state = OLD.new_state
       AND NEW.reason_code = OLD.reason_code
       AND NEW.reason = OLD.reason
       AND NEW.evidence IS NOT DISTINCT FROM OLD.evidence
       AND NEW.recovered_message_id IS NOT DISTINCT FROM OLD.recovered_message_id
       AND NEW.created_at = OLD.created_at
    THEN
      RETURN NEW;
    END IF;

    RAISE EXCEPTION 'social_comment_reconciliations is append-only and cannot be updated';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id) THEN
      RAISE EXCEPTION 'social_comment_reconciliations rows cannot be deleted while the owning account exists';
    END IF;
    RETURN OLD;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_social_comment_reconciliations_immutable ON social_comment_reconciliations;
CREATE TRIGGER trg_social_comment_reconciliations_immutable
  BEFORE UPDATE OR DELETE ON social_comment_reconciliations
  FOR EACH ROW EXECUTE FUNCTION prevent_social_comment_reconciliations_mutation();

-- 4. Comment Automation Rules (Disabled by Default)
CREATE TABLE IF NOT EXISTS comment_automation_rules (
  id                            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                    UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  channel                       TEXT NOT NULL DEFAULT 'all' CHECK (channel IN ('all', 'instagram', 'facebook')),
  enabled                       BOOLEAN NOT NULL DEFAULT FALSE,
  mode                          TEXT NOT NULL DEFAULT 'approval' CHECK (mode IN ('approval', 'auto')),
  keywords                      TEXT[] NOT NULL DEFAULT '{}',
  external_media_id             TEXT,
  product_id                    UUID REFERENCES products(id) ON DELETE SET NULL,
  public_reply_enabled          BOOLEAN NOT NULL DEFAULT TRUE,
  public_reply_template         TEXT,
  private_reply_enabled         BOOLEAN NOT NULL DEFAULT FALSE,
  private_reply_template        TEXT,
  use_ai_reply                  BOOLEAN NOT NULL DEFAULT TRUE,
  min_classification_confidence NUMERIC(4,3) NOT NULL DEFAULT 0.850
                                CHECK (min_classification_confidence >= 0 AND min_classification_confidence <= 1),
  min_reply_confidence          NUMERIC(4,3) NOT NULL DEFAULT 0.850
                                CHECK (min_reply_confidence >= 0 AND min_reply_confidence <= 1),
  escalate_complaints           BOOLEAN NOT NULL DEFAULT TRUE,
  created_at                    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_comment_rules_account_enabled
  ON comment_automation_rules (account_id, channel, enabled);

-- 5. Explicit Table & Function Privileges + SELECT-Only Tenant RLS (All 4 Tables)
ALTER TABLE social_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_comment_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE social_comment_reconciliations ENABLE ROW LEVEL SECURITY;
ALTER TABLE comment_automation_rules ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  social_comments,
  social_comment_replies,
  social_comment_reconciliations,
  comment_automation_rules
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE
  social_comments,
  social_comment_replies,
  social_comment_reconciliations,
  comment_automation_rules
TO authenticated;

GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLE
  social_comments,
  social_comment_replies,
  social_comment_reconciliations,
  comment_automation_rules
TO service_role;

REVOKE ALL ON FUNCTION enforce_social_comment_deletion_invariants() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION enforce_social_comment_deletion_invariants() TO service_role;

REVOKE ALL ON FUNCTION prevent_social_comment_reconciliations_mutation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION prevent_social_comment_reconciliations_mutation() TO service_role;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'social_comments',
    'social_comment_replies',
    'social_comment_reconciliations',
    'comment_automation_rules'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "%s_workspace_select_only" ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "%s_workspace_select_only" ON %I FOR SELECT TO authenticated USING (
        account_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM team_members tm
          WHERE tm.account_id = %I.account_id
            AND tm.user_id = auth.uid()
            AND tm.invite_status = ''accepted''
            AND (tm.status IS NULL OR tm.status = ''active'')
            AND tm.role IN (''admin'', ''agent'')
        )
      )',
      tbl, tbl, tbl
    );
  END LOOP;
END $$;

-- Self-contained updated_at trigger function (safe if migration 036 was not applied)
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS update_social_comments_updated_at ON social_comments;
CREATE TRIGGER update_social_comments_updated_at
  BEFORE UPDATE ON social_comments
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_social_comment_replies_updated_at ON social_comment_replies;
CREATE TRIGGER update_social_comment_replies_updated_at
  BEFORE UPDATE ON social_comment_replies
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

DROP TRIGGER IF EXISTS update_comment_automation_rules_updated_at ON comment_automation_rules;
CREATE TRIGGER update_comment_automation_rules_updated_at
  BEFORE UPDATE ON comment_automation_rules
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

NOTIFY pgrst, 'reload schema';
