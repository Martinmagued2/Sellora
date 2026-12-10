-- ============================================================================
-- Migration 079: Core Foundations (W1 InstaPay Billing + W3 Atomic Webhooks/Jobs)
-- Additive-only, idempotent, workspace-RLS protected.
-- ============================================================================

-- 1. Merchant InstaPay / Mobile Wallet details on accounts
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS instapay_handle TEXT,
  ADD COLUMN IF NOT EXISTS wallet_number TEXT,
  ADD COLUMN IF NOT EXISTS wallet_provider TEXT DEFAULT 'vodafone_cash';

-- 2. Manually verified InstaPay SaaS subscription payment requests (W1)
CREATE TABLE IF NOT EXISTS public.subscription_payment_requests (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  billing_cycle TEXT NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly', 'annual')),
  amount_egp NUMERIC(10, 2) NOT NULL CHECK (amount_egp >= 0),
  transaction_ref TEXT,
  sender_handle TEXT,
  receipt_url TEXT,
  status TEXT NOT NULL DEFAULT 'pending_review' CHECK (status IN ('pending_review', 'approved', 'rejected')),
  reviewed_by UUID,
  reviewed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sub_pay_req_account_status
  ON public.subscription_payment_requests (account_id, status, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sub_pay_req_unique_ref
  ON public.subscription_payment_requests (account_id, lower(trim(transaction_ref)))
  WHERE transaction_ref IS NOT NULL AND status IN ('pending_review', 'approved');

ALTER TABLE public.subscription_payment_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sub_pay_req_workspace_select" ON public.subscription_payment_requests;
CREATE POLICY "sub_pay_req_workspace_select"
  ON public.subscription_payment_requests FOR SELECT
  USING (
    account_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.team_members tm
      WHERE tm.account_id = subscription_payment_requests.account_id
        AND tm.user_id = auth.uid()
        AND tm.invite_status = 'accepted'
        AND (tm.status IS NULL OR tm.status = 'active')
    )
  );

DROP POLICY IF EXISTS "sub_pay_req_owner_insert" ON public.subscription_payment_requests;
CREATE POLICY "sub_pay_req_owner_insert"
  ON public.subscription_payment_requests FOR INSERT
  WITH CHECK (account_id = auth.uid());

-- 3. Atomic Idempotent Webhook Event Log with Processing Leases & DLQ (W3 / W10)
CREATE TABLE IF NOT EXISTS public.webhook_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'dead_letter')),
  locked_by TEXT,
  lease_expires_at TIMESTAMPTZ,
  attempts INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 5,
  next_retry_at TIMESTAMPTZ,
  payload JSONB NOT NULL,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  UNIQUE (provider, external_event_id)
);

CREATE INDEX IF NOT EXISTS idx_webhook_events_claim
  ON public.webhook_events (status, lease_expires_at, next_retry_at);

CREATE INDEX IF NOT EXISTS idx_webhook_events_account_created
  ON public.webhook_events (account_id, created_at DESC);

ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "webhook_events_workspace_select" ON public.webhook_events;
CREATE POLICY "webhook_events_workspace_select"
  ON public.webhook_events FOR SELECT
  USING (
    account_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.team_members tm
      WHERE tm.account_id = webhook_events.account_id
        AND tm.user_id = auth.uid()
        AND tm.invite_status = 'accepted'
        AND (tm.status IS NULL OR tm.status = 'active')
    )
  );

-- Atomic claim RPC: inserts if new, or acquires lease if pending/failed-ready/expired-lease.
-- Returns claimed row or empty set if already completed or actively leased.
CREATE OR REPLACE FUNCTION public.claim_webhook_event(
  p_provider TEXT,
  p_external_event_id TEXT,
  p_account_id UUID,
  p_payload JSONB,
  p_worker_id TEXT,
  p_lease_seconds INT DEFAULT 60
)
RETURNS TABLE (
  id UUID,
  status TEXT,
  attempts INT,
  max_attempts INT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.webhook_events (provider, external_event_id, account_id, payload, status)
  VALUES (p_provider, p_external_event_id, p_account_id, p_payload, 'pending')
  ON CONFLICT (provider, external_event_id) DO NOTHING;

  RETURN QUERY
  UPDATE public.webhook_events we
  SET
    status = 'processing',
    locked_by = p_worker_id,
    lease_expires_at = now() + make_interval(secs => GREATEST(10, p_lease_seconds)),
    attempts = we.attempts + 1,
    account_id = COALESCE(we.account_id, p_account_id)
  WHERE we.provider = p_provider
    AND we.external_event_id = p_external_event_id
    AND we.attempts < we.max_attempts
    AND (
      we.status = 'pending'
      OR (we.status = 'failed' AND (we.next_retry_at IS NULL OR we.next_retry_at <= now()))
      OR (we.status = 'processing' AND we.lease_expires_at < now())
    )
  RETURNING we.id, we.status, we.attempts, we.max_attempts;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_webhook_event(TEXT, TEXT, UUID, JSONB, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_webhook_event(TEXT, TEXT, UUID, JSONB, TEXT, INT) TO service_role;

-- 4. Durable Background Job Audit Table (W3 / W10)
CREATE TABLE IF NOT EXISTS public.job_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID REFERENCES public.accounts(id) ON DELETE SET NULL,
  job_type TEXT NOT NULL,
  dedup_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed', 'dead_letter')),
  attempts INT NOT NULL DEFAULT 0,
  payload JSONB,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_job_runs_account_status
  ON public.job_runs (account_id, status, created_at DESC);

ALTER TABLE public.job_runs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "job_runs_workspace_select" ON public.job_runs;
CREATE POLICY "job_runs_workspace_select"
  ON public.job_runs FOR SELECT
  USING (
    account_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.team_members tm
      WHERE tm.account_id = job_runs.account_id
        AND tm.user_id = auth.uid()
        AND tm.invite_status = 'accepted'
        AND (tm.status IS NULL OR tm.status = 'active')
    )
  );

-- ============================================================================
-- ROLLBACK STRATEGY (Run manually only if reverting pre-launch)
-- ============================================================================
-- DROP FUNCTION IF EXISTS public.claim_webhook_event(TEXT, TEXT, UUID, JSONB, TEXT, INT);
-- DROP TABLE IF EXISTS public.job_runs;
-- DROP TABLE IF EXISTS public.webhook_events;
-- DROP TABLE IF EXISTS public.subscription_payment_requests;
-- -- Note: Nullable columns on public.accounts (instapay_handle, wallet_number, wallet_provider)
-- -- are intentionally kept on rollback to avoid accidental merchant data loss.
