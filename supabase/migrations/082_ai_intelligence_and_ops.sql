-- ============================================================================
-- Migration 082: Advanced AI Intelligence & Agent Operations Layer
--
-- Creates tenant-isolated, indexed tables for:
--   1. customer_memories           — Persistent structured customer intelligence
--   2. agent_execution_traces      — Unified analytics + observability traces
--   3. agent_tool_logs             — Redacted tool execution logs
--   4. proactive_workflows         — Merchant-configured proactive workflows
--   5. proactive_workflow_runs     — Idempotent proactive execution history
--
-- Safety:
--   - All tables use IF NOT EXISTS and strict RLS tenant isolation via account_id.
--   - Zero changes to existing channels, orders, customers, or conversations data.
--
-- Rollback (if ever needed):
--   DROP TABLE IF EXISTS proactive_workflow_runs CASCADE;
--   DROP TABLE IF EXISTS proactive_workflows CASCADE;
--   DROP TABLE IF EXISTS agent_tool_logs CASCADE;
--   DROP TABLE IF EXISTS agent_execution_traces CASCADE;
--   DROP TABLE IF EXISTS customer_memories CASCADE;
--   NOTIFY pgrst, 'reload schema';
-- ============================================================================

-- 1. Persistent Structured Customer Memory
CREATE TABLE IF NOT EXISTS customer_memories (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  customer_id     UUID NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  category        TEXT NOT NULL CHECK (category IN (
                    'preference_category', 'preference_color', 'preference_size',
                    'preference_style', 'preference_budget', 'preference_language',
                    'purchase_pattern', 'product_interest', 'unresolved_issue',
                    'complaint_history', 'conversation_fact'
                  )),
  memory_key      TEXT NOT NULL,
  memory_value    TEXT NOT NULL,
  provenance      TEXT NOT NULL CHECK (provenance IN ('explicit', 'observed', 'inferred')),
  confidence      NUMERIC(4,3) NOT NULL DEFAULT 0.800 CHECK (confidence >= 0 AND confidence <= 1),
  source          TEXT NOT NULL DEFAULT 'customer_message',
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'superseded', 'deleted')),
  expires_at      TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_customer_memories_active_key
  ON customer_memories (account_id, customer_id, category, memory_key)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_customer_memories_lookup
  ON customer_memories (account_id, customer_id, status, confidence DESC);

CREATE INDEX IF NOT EXISTS idx_customer_memories_expires
  ON customer_memories (expires_at)
  WHERE expires_at IS NOT NULL AND status = 'active';

-- 2. Unified Agent Execution Traces (Analytics + Observability)
CREATE TABLE IF NOT EXISTS agent_execution_traces (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id          UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id     UUID REFERENCES conversations(id) ON DELETE SET NULL,
  customer_id         UUID REFERENCES customers(id) ON DELETE SET NULL,
  idempotency_key     TEXT,
  channel             TEXT DEFAULT 'unknown',
  agent_name          TEXT NOT NULL,
  router_intent       TEXT,
  routing_source      TEXT,
  handoff_from        TEXT,
  handoff_to          TEXT,
  provider            TEXT,
  model               TEXT,
  latency_ms          INTEGER DEFAULT 0,
  prompt_tokens       INTEGER DEFAULT 0,
  completion_tokens   INTEGER DEFAULT 0,
  total_tokens        INTEGER DEFAULT 0,
  estimated_cost_usd  NUMERIC(10,6) DEFAULT 0,
  tool_calls_count    INTEGER DEFAULT 0,
  tool_failures_count INTEGER DEFAULT 0,
  escalated           BOOLEAN DEFAULT FALSE,
  escalation_reason   TEXT,
  order_created       BOOLEAN DEFAULT FALSE,
  order_id            UUID,
  order_revenue       NUMERIC(12,2) DEFAULT 0,
  coupon_used         BOOLEAN DEFAULT FALSE,
  resolution_status   TEXT DEFAULT 'open',
  error_category      TEXT,
  error_severity      TEXT,
  error_message       TEXT,
  timeline            JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_agent_traces_idempotency
  ON agent_execution_traces (account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_agent_traces_account_time
  ON agent_execution_traces (account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_traces_conversation
  ON agent_execution_traces (account_id, conversation_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_traces_agent_channel
  ON agent_execution_traces (account_id, agent_name, channel, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_agent_traces_errors
  ON agent_execution_traces (error_severity, created_at DESC)
  WHERE error_category IS NOT NULL;

-- 3. Granular Tool Execution Logs (Redacted Metadata Only)
CREATE TABLE IF NOT EXISTS agent_tool_logs (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trace_id        UUID REFERENCES agent_execution_traces(id) ON DELETE CASCADE,
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id UUID,
  agent_name      TEXT NOT NULL,
  tool_name       TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('success', 'error', 'blocked')),
  duration_ms     INTEGER DEFAULT 0,
  input_metadata  JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  error_category  TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_agent_tool_logs_trace
  ON agent_tool_logs (trace_id);

CREATE INDEX IF NOT EXISTS idx_agent_tool_logs_account_time
  ON agent_tool_logs (account_id, created_at DESC);

-- 4. Proactive Agent Workflows (Merchant Configuration)
CREATE TABLE IF NOT EXISTS proactive_workflows (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id                UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  workflow_type             TEXT NOT NULL CHECK (workflow_type IN ('abandoned_purchase', 'unresolved_support', 'sales_opportunity')),
  name                      TEXT NOT NULL,
  is_enabled                BOOLEAN NOT NULL DEFAULT FALSE,
  is_paused                 BOOLEAN NOT NULL DEFAULT FALSE,
  inactivity_minutes        INTEGER NOT NULL DEFAULT 60 CHECK (inactivity_minutes >= 5 AND inactivity_minutes <= 10080),
  cooldown_hours            INTEGER NOT NULL DEFAULT 48 CHECK (cooldown_hours >= 1 AND cooldown_hours <= 720),
  max_attempts              INTEGER NOT NULL DEFAULT 2 CHECK (max_attempts >= 1 AND max_attempts <= 5),
  quiet_hours_start         INTEGER NOT NULL DEFAULT 22 CHECK (quiet_hours_start >= 0 AND quiet_hours_start <= 23),
  quiet_hours_end           INTEGER NOT NULL DEFAULT 9 CHECK (quiet_hours_end >= 0 AND quiet_hours_end <= 23),
  timezone                  TEXT NOT NULL DEFAULT 'Africa/Cairo',
  require_marketing_consent BOOLEAN NOT NULL DEFAULT TRUE,
  segment_filter            JSONB NOT NULL DEFAULT '{}'::jsonb,
  message_template          TEXT,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, workflow_type)
);

-- 5. Proactive Workflow Execution History (Idempotent)
CREATE TABLE IF NOT EXISTS proactive_workflow_runs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id       UUID REFERENCES proactive_workflows(id) ON DELETE CASCADE,
  account_id        UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  customer_id       UUID REFERENCES customers(id) ON DELETE SET NULL,
  conversation_id   UUID REFERENCES conversations(id) ON DELETE SET NULL,
  idempotency_key   TEXT NOT NULL,
  workflow_type     TEXT NOT NULL,
  channel           TEXT,
  status            TEXT NOT NULL CHECK (status IN (
                      'pending', 'sent', 'skipped_quiet_hours', 'skipped_consent',
                      'skipped_window', 'skipped_completed_order', 'skipped_cooldown',
                      'cancelled', 'failed'
                    )),
  generated_message TEXT,
  skip_reason       TEXT,
  error_message     TEXT,
  attempt_count     INTEGER NOT NULL DEFAULT 1,
  next_retry_at     TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at      TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_proactive_runs_idempotency
  ON proactive_workflow_runs (account_id, idempotency_key);

CREATE INDEX IF NOT EXISTS idx_proactive_runs_account_time
  ON proactive_workflow_runs (account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_proactive_runs_cooldown
  ON proactive_workflow_runs (account_id, customer_id, workflow_type, created_at DESC);

-- ─── Row-Level Security (Strict Tenant Isolation) ───
ALTER TABLE customer_memories ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_execution_traces ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_tool_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE proactive_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE proactive_workflow_runs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'customer_memories',
    'agent_execution_traces',
    'agent_tool_logs',
    'proactive_workflows',
    'proactive_workflow_runs'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS "tenant_isolation_%s" ON %I', tbl, tbl);
    EXECUTE format(
      'CREATE POLICY "tenant_isolation_%s" ON %I FOR ALL USING (
        account_id = auth.uid()
        OR EXISTS (
          SELECT 1 FROM team_members tm
          WHERE tm.account_id = %I.account_id
            AND tm.user_id = auth.uid()
            AND tm.invite_status = ''accepted''
            AND (tm.status IS NULL OR tm.status = ''active'')
        )
      )',
      tbl, tbl, tbl
    );
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
