-- ============================================================================
-- Migration 087: Commerce & AI Controls + Payment Verification Schema Hardening
-- ============================================================================
-- Idempotent, backward-compatible migration ensuring all columns and CHECK
-- constraints required by:
--   1. Business Owner Control Center (accounts.settings + payment/AI fields)
--   2. InstaPay / Mobile Wallet payment proof review (orders.payment_status & OCR)
--   3. Persistent conversation state (conversations.metadata)
-- ============================================================================

-- 1. Ensure Business Owner Control Center columns exist on `accounts`
ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS settings JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS instapay_handle TEXT,
  ADD COLUMN IF NOT EXISTS wallet_number TEXT,
  ADD COLUMN IF NOT EXISTS wallet_provider TEXT DEFAULT 'Vodafone Cash',
  ADD COLUMN IF NOT EXISTS ai_dialect TEXT DEFAULT 'egyptian',
  ADD COLUMN IF NOT EXISTS ai_confidence_threshold INTEGER DEFAULT 0,
  ADD COLUMN IF NOT EXISTS after_hours_auto_pilot BOOLEAN DEFAULT false;

COMMENT ON COLUMN public.accounts.settings IS
  'Structured merchant commerce & AI control preferences (cod_enabled, ai_auto_confirm_cod, instapay_enabled, instapay_account_name, wallet_enabled, payment_instructions, payment_verification_mode, shipping_fee, free_shipping_threshold, ai_franco_enabled).';

-- 2. Ensure payment proof & OCR verification columns exist on `orders`
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS payment_screenshot_url TEXT,
  ADD COLUMN IF NOT EXISTS payment_ocr_result JSONB DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS payment_verified_by_ocr BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMPTZ;

-- 3. Expand `orders.payment_status` & `orders.status` CHECK constraints (if present)
--    so `awaiting_payment`, `pending_verification`, `pending`, `failed`, and `processing` are accepted.
DO $$
DECLARE
  c_name TEXT;
BEGIN
  -- Drop any existing payment_status CHECK constraint on public.orders
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.orders'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%payment_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', c_name);
  END LOOP;

  ALTER TABLE public.orders
    ADD CONSTRAINT orders_payment_status_check
    CHECK (payment_status IN (
      'unpaid',
      'pending',
      'awaiting_payment',
      'pending_verification',
      'paid',
      'failed',
      'refunded'
    ));

  -- Drop any existing status CHECK constraint on public.orders (excluding payment_status)
  FOR c_name IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.orders'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%status%'
      AND pg_get_constraintdef(oid) NOT ILIKE '%payment_status%'
  LOOP
    EXECUTE format('ALTER TABLE public.orders DROP CONSTRAINT %I', c_name);
  END LOOP;

  ALTER TABLE public.orders
    ADD CONSTRAINT orders_status_check
    CHECK (status IN (
      'draft',
      'pending',
      'confirmed',
      'processing',
      'shipped',
      'delivered',
      'cancelled',
      'returned'
    ));
END $$;

-- Helpful partial index for fast "Awaiting Verification" Orders filter
CREATE INDEX IF NOT EXISTS idx_orders_account_pending_verification
  ON public.orders (account_id, created_at DESC)
  WHERE payment_status = 'pending_verification';

-- 4. Ensure `conversations.metadata` exists for persistent sales-flow state
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 5. Refresh PostgREST schema cache so new columns are immediately visible
NOTIFY pgrst, 'reload schema';

-- Rollback notes (non-destructive):
-- DROP INDEX IF EXISTS public.idx_orders_account_pending_verification;
-- (Columns are additive/nullable or JSONB default '{}' and safe to leave in place.)
