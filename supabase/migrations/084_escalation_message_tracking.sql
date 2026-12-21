-- ═════════════════════════════════════════════════════════════════════════════
-- Migration 084: Message-Level & Conversation-Level Escalation Tracking
-- ═════════════════════════════════════════════════════════════════════════════
-- Adds backward-compatible escalation columns to existing `messages` and
-- `conversations` tables (no duplicate tables):
--   - Flags the exact customer message that triggered AI escalation
--   - Stores category + short, actionable AI explanation on both message & convo
--   - Tracks escalation lifecycle (open -> acknowledged -> resolved) with actor & timestamps
--
-- Rollback:
--   DROP INDEX IF EXISTS idx_messages_escalated;
--   DROP INDEX IF EXISTS idx_conversations_escalation_open;
--   ALTER TABLE public.conversations
--     DROP COLUMN IF EXISTS escalation_status,
--     DROP COLUMN IF EXISTS escalation_category,
--     DROP COLUMN IF EXISTS escalation_message_id,
--     DROP COLUMN IF EXISTS escalated_at,
--     DROP COLUMN IF EXISTS escalation_acknowledged_at,
--     DROP COLUMN IF EXISTS escalation_acknowledged_by,
--     DROP COLUMN IF EXISTS escalation_resolved_at,
--     DROP COLUMN IF EXISTS escalation_resolved_by;
--   ALTER TABLE public.messages
--     DROP COLUMN IF EXISTS is_escalated,
--     DROP COLUMN IF EXISTS escalation_category,
--     DROP COLUMN IF EXISTS escalation_reason,
--     DROP COLUMN IF EXISTS escalated_at;

-- 1. Message-level escalation flag & short explanation
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS is_escalated BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS escalation_category TEXT,
  ADD COLUMN IF NOT EXISTS escalation_reason TEXT,
  ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_messages_escalated
  ON public.messages(conversation_id, created_at DESC)
  WHERE is_escalated = TRUE;

-- 2. Conversation-level escalation metadata & lifecycle tracking
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS escalation_status TEXT NOT NULL DEFAULT 'none'
    CHECK (escalation_status IN ('none', 'open', 'acknowledged', 'resolved')),
  ADD COLUMN IF NOT EXISTS escalation_category TEXT,
  ADD COLUMN IF NOT EXISTS escalation_message_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS escalated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS escalation_acknowledged_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS escalation_acknowledged_by UUID,
  ADD COLUMN IF NOT EXISTS escalation_resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS escalation_resolved_by UUID;

CREATE INDEX IF NOT EXISTS idx_conversations_escalation_open
  ON public.conversations(account_id, escalation_status, escalated_at DESC)
  WHERE escalation_status IN ('open', 'acknowledged');

-- Backfill existing needs_attention conversations so they appear as open escalations
UPDATE public.conversations
SET
  escalation_status = 'open',
  escalated_at = COALESCE(escalated_at, updated_at, created_at)
WHERE status = 'needs_attention'
  AND escalation_status = 'none';

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
