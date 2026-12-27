-- ============================================================================
-- Migration 088: Egypt Commerce Growth Suite
--   1. Product COGS (`products.cost_price`) for true Net Profit analytics
--   2. Merchant Expense Ledger (`merchant_expenses`) with strict tenant RLS
--   3. COD Risk Scoring & Customer Blacklist (`customers.is_blacklisted`, `orders.cod_risk_*`, `orders.shipping_zone`)
--   4. Storefront Ad Tracking (`stores.meta_pixel_id`, `stores.tiktok_pixel_id`)
-- ============================================================================

-- 1. Product COGS (unit cost price)
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS cost_price NUMERIC(12, 2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.products.cost_price IS
  'Unit cost of goods sold (COGS) used to calculate true merchant gross and net profit.';

-- 2. Customer Blacklist (COD Fake-Order Shield)
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS is_blacklisted BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS blacklist_reason TEXT,
  ADD COLUMN IF NOT EXISTS blacklisted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_customers_account_blacklisted
  ON public.customers (account_id)
  WHERE is_blacklisted = true;

-- 3. Order COD Risk & Shipping Zone Metadata
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS cod_risk_score INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS cod_risk_level TEXT NOT NULL DEFAULT 'low',
  ADD COLUMN IF NOT EXISTS cod_risk_reasons JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS shipping_zone TEXT;

-- 4. Storefront Ad Pixels (public pixel IDs only; CAPI access token stays encrypted on accounts/settings server-side)
ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS meta_pixel_id TEXT,
  ADD COLUMN IF NOT EXISTS tiktok_pixel_id TEXT;

-- 5. Merchant Expense Ledger (for True Net Profit Accounting)
CREATE TABLE IF NOT EXISTS public.merchant_expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'other'
    CHECK (category IN ('ads', 'packaging', 'shipping_loss', 'salaries', 'rent', 'software', 'other')),
  amount NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  currency TEXT NOT NULL DEFAULT 'EGP',
  expense_date DATE NOT NULL DEFAULT CURRENT_DATE,
  notes TEXT,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_merchant_expenses_account_date
  ON public.merchant_expenses (account_id, expense_date DESC);

CREATE INDEX IF NOT EXISTS idx_merchant_expenses_account_category
  ON public.merchant_expenses (account_id, category);

ALTER TABLE public.merchant_expenses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Workspace owners and accepted members can view expenses" ON public.merchant_expenses;
CREATE POLICY "Workspace owners and accepted members can view expenses"
  ON public.merchant_expenses FOR SELECT
  USING (
    account_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.team_members tm
      WHERE tm.account_id = merchant_expenses.account_id
        AND tm.user_id = auth.uid()
        AND tm.invite_status = 'accepted'
    )
  );

DROP POLICY IF EXISTS "Workspace owners and admins can manage expenses" ON public.merchant_expenses;
CREATE POLICY "Workspace owners and admins can manage expenses"
  ON public.merchant_expenses FOR ALL
  USING (
    account_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.team_members tm
      WHERE tm.account_id = merchant_expenses.account_id
        AND tm.user_id = auth.uid()
        AND tm.invite_status = 'accepted'
        AND tm.role IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    account_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.team_members tm
      WHERE tm.account_id = merchant_expenses.account_id
        AND tm.user_id = auth.uid()
        AND tm.invite_status = 'accepted'
        AND tm.role IN ('owner', 'admin')
    )
  );

-- Refresh PostgREST schema cache
NOTIFY pgrst, 'reload schema';

-- Rollback notes (non-destructive):
-- DROP TABLE IF EXISTS public.merchant_expenses;
-- DROP INDEX IF EXISTS public.idx_customers_account_blacklisted;
