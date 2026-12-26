-- ============================================================================
-- Migration 086: AI RAG Observability Telemetry & Auto-Summary Tracking
--
-- Extends existing `agent_execution_traces` and `conversations` tables
-- (zero duplicate tables):
--   1. Tracks retrieval latency, memories retrieved, vector search usage,
--      personalization effectiveness, and hallucination guardrail triggers.
--   2. Tracks auto-summary freshness on conversations so long chats refresh
--      their AI summary automatically every 8+ messages without redundant calls.
--
-- Rollback:
--   ALTER TABLE public.agent_execution_traces
--     DROP COLUMN IF EXISTS retrieval_latency_ms,
--     DROP COLUMN IF EXISTS memories_retrieved_count,
--     DROP COLUMN IF EXISTS used_vector_search,
--     DROP COLUMN IF EXISTS hallucination_guard_triggered,
--     DROP COLUMN IF EXISTS personalization_used;
--   ALTER TABLE public.conversations
--     DROP COLUMN IF EXISTS summary_updated_at,
--     DROP COLUMN IF EXISTS summary_message_count;
--   NOTIFY pgrst, 'reload schema';
-- ============================================================================

ALTER TABLE public.agent_execution_traces
  ADD COLUMN IF NOT EXISTS retrieval_latency_ms INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS memories_retrieved_count INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS used_vector_search BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS hallucination_guard_triggered BOOLEAN DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS personalization_used BOOLEAN DEFAULT FALSE;

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS summary_updated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS summary_message_count INTEGER DEFAULT 0;

NOTIFY pgrst, 'reload schema';
