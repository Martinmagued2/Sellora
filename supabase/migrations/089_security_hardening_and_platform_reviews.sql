-- ============================================================================
-- Migration 089: Security Hardening, RLS Lockdown, Missing Tables & Platform Reviews
-- ============================================================================

-- 1. PROTECT PRIVILEGED COLUMNS ON `accounts` FROM SELF-ESCALATION VIA RLS
-- Prevents any authenticated client from modifying role, plan, billing, 2FA state,
-- referral credits, or white-label flags directly via PostgREST/Supabase client.
CREATE OR REPLACE FUNCTION public.protect_accounts_privileged_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $fn$
DECLARE
  jwt_role TEXT := COALESCE(current_setting('request.jwt.claim.role', true), '');
  new_j JSONB := to_jsonb(NEW);
  old_j JSONB;
  col TEXT;
  protected_cols TEXT[] := ARRAY[
    'role',
    'plan',
    'plan_status',
    'subscription_ends_at',
    'trial_ends_at',
    'referral_credits',
    'totp_enabled',
    'totp_secret',
    'totp_backup_codes',
    'two_factor_verified_at',
    'last_totp_time_step',
    'stripe_customer_id',
    'stripe_subscription_id',
    'is_whitelabel',
    'custom_domain',
    'verified_status'
  ];
BEGIN
  -- Allow service_role and database superusers / migrations
  IF jwt_role = 'service_role'
     OR current_user IN ('postgres', 'supabase_admin', 'service_role')
     OR auth.role() = 'service_role' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Block client-initiated insertion of privileged values (schema-safe via JSONB)
    IF COALESCE(new_j->>'role', 'user') <> 'user'
       OR COALESCE(new_j->>'plan', 'starter') NOT IN ('starter', 'free')
       OR COALESCE(new_j->>'plan_status', 'trialing') NOT IN ('trialing', 'trial', 'free')
       OR COALESCE((new_j->>'totp_enabled')::boolean, false) = true
       OR (new_j ? 'totp_secret' AND new_j->>'totp_secret' IS NOT NULL)
       OR (new_j ? 'totp_backup_codes' AND new_j->'totp_backup_codes' NOT IN ('null'::jsonb, '[]'::jsonb))
       OR (new_j ? 'two_factor_verified_at' AND new_j->>'two_factor_verified_at' IS NOT NULL)
       OR COALESCE((new_j->>'referral_credits')::numeric, 0) <> 0
       OR (new_j ? 'stripe_customer_id' AND new_j->>'stripe_customer_id' IS NOT NULL)
       OR (new_j ? 'stripe_subscription_id' AND new_j->>'stripe_subscription_id' IS NOT NULL)
       OR COALESCE((new_j->>'is_whitelabel')::boolean, false) = true
       OR (new_j ? 'custom_domain' AND new_j->>'custom_domain' IS NOT NULL)
       OR COALESCE(new_j->>'verified_status', 'unverified') NOT IN ('unverified', 'pending')
    THEN
      RAISE EXCEPTION 'Forbidden: privileged account fields cannot be set by clients'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    old_j := to_jsonb(OLD);
    FOREACH col IN ARRAY protected_cols LOOP
      IF (new_j -> col) IS DISTINCT FROM (old_j -> col) THEN
        RAISE EXCEPTION 'Forbidden: privileged account field "%" can only be modified by the server', col
          USING ERRCODE = '42501';
      END IF;
    END LOOP;
  END IF;

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_protect_accounts_privileged_columns ON public.accounts;
CREATE TRIGGER trg_protect_accounts_privileged_columns
  BEFORE INSERT OR UPDATE ON public.accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_accounts_privileged_columns();

-- 2. LOCK DOWN THE 4 OPEN FLAGSHIP TABLES (078_sellora_flagships.sql)
-- These tables are scoped by `store_id` referencing `public.stores(id)` (which holds `account_id`).
DO $do$
BEGIN
  IF to_regclass('public.intent_sessions') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.intent_sessions ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Allow public read/write intent sessions" ON public.intent_sessions$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users manage own intent_sessions" ON public.intent_sessions$sql$;
    EXECUTE $sql$
      CREATE POLICY "Users manage own intent_sessions" ON public.intent_sessions
        FOR ALL TO authenticated
        USING (
          EXISTS (
            SELECT 1 FROM public.stores s
            WHERE s.id = store_id
              AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.stores s
            WHERE s.id = store_id
              AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
          )
        )
    $sql$;
  END IF;

  IF to_regclass('public.social_haggle_settings') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.social_haggle_settings ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Allow store access haggle settings" ON public.social_haggle_settings$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users manage own social_haggle_settings" ON public.social_haggle_settings$sql$;
    EXECUTE $sql$
      CREATE POLICY "Users manage own social_haggle_settings" ON public.social_haggle_settings
        FOR ALL TO authenticated
        USING (
          EXISTS (
            SELECT 1 FROM public.stores s
            WHERE s.id = store_id
              AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.stores s
            WHERE s.id = store_id
              AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
          )
        )
    $sql$;
  END IF;

  IF to_regclass('public.creative_assets') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.creative_assets ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Allow store access creative assets" ON public.creative_assets$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users manage own creative_assets" ON public.creative_assets$sql$;
    EXECUTE $sql$
      CREATE POLICY "Users manage own creative_assets" ON public.creative_assets
        FOR ALL TO authenticated
        USING (
          EXISTS (
            SELECT 1 FROM public.stores s
            WHERE s.id = store_id
              AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.stores s
            WHERE s.id = store_id
              AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
          )
        )
    $sql$;
  END IF;

  IF to_regclass('public.ai_safety_shield_logs') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.ai_safety_shield_logs ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Allow store access ai safety logs" ON public.ai_safety_shield_logs$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users manage own ai_safety_shield_logs" ON public.ai_safety_shield_logs$sql$;
    EXECUTE $sql$
      CREATE POLICY "Users manage own ai_safety_shield_logs" ON public.ai_safety_shield_logs
        FOR ALL TO authenticated
        USING (
          EXISTS (
            SELECT 1 FROM public.stores s
            WHERE s.id = store_id
              AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
          )
        )
        WITH CHECK (
          EXISTS (
            SELECT 1 FROM public.stores s
            WHERE s.id = store_id
              AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
          )
        )
    $sql$;
  END IF;
END $do$;

-- 3. ENABLE RLS ON `meta_oauth_debug` (previously had NO RLS)
DO $do$
BEGIN
  IF to_regclass('public.meta_oauth_debug') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.meta_oauth_debug ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Admins read meta_oauth_debug" ON public.meta_oauth_debug$sql$;
    EXECUTE $sql$
      CREATE POLICY "Admins read meta_oauth_debug" ON public.meta_oauth_debug
        FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM public.accounts WHERE id = auth.uid() AND role = 'admin'))
    $sql$;
  END IF;
END $do$;

-- 4. DROP ANY OPEN `USING (true)` POLICIES RE-INTRODUCED ON `notifications`
DO $do$
BEGIN
  IF to_regclass('public.notifications') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Enable all access for authenticated users" ON public.notifications$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Allow all" ON public.notifications$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Service role full access" ON public.notifications$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users can view own notifications" ON public.notifications$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users manage own notifications" ON public.notifications$sql$;
    EXECUTE $sql$
      CREATE POLICY "Users manage own notifications" ON public.notifications
        FOR ALL TO authenticated
        USING (account_id = auth.uid() OR public.is_team_member(account_id))
        WITH CHECK (account_id = auth.uid() OR public.is_team_member(account_id))
    $sql$;
  END IF;
END $do$;

-- 5. LOCK DOWN `email_unsubscribes` (fix `OR token IS NOT NULL` leak & anon insert)
DO $do$
BEGIN
  IF to_regclass('public.email_unsubscribes') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.email_unsubscribes ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$REVOKE ALL ON public.email_unsubscribes FROM anon$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users can read own unsubscribes" ON public.email_unsubscribes$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Allow public unsubscribe insert" ON public.email_unsubscribes$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users manage own email_unsubscribes" ON public.email_unsubscribes$sql$;
    EXECUTE $sql$
      CREATE POLICY "Users manage own email_unsubscribes" ON public.email_unsubscribes
        FOR ALL TO authenticated
        USING (account_id = auth.uid() OR public.is_team_member(account_id))
        WITH CHECK (account_id = auth.uid() OR public.is_team_member(account_id))
    $sql$;
  END IF;
END $do$;

-- 6. LOCK DOWN `loyalty_tiers` (global tiers read-only for authenticated; mutations tenant-scoped)
DO $do$
BEGIN
  IF to_regclass('public.loyalty_tiers') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.loyalty_tiers ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users can manage own loyalty tiers" ON public.loyalty_tiers$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Loyalty tiers select" ON public.loyalty_tiers$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Loyalty tiers write" ON public.loyalty_tiers$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Loyalty tiers insert" ON public.loyalty_tiers$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Loyalty tiers update" ON public.loyalty_tiers$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Loyalty tiers delete" ON public.loyalty_tiers$sql$;
    EXECUTE $sql$
      CREATE POLICY "Loyalty tiers select" ON public.loyalty_tiers
        FOR SELECT TO authenticated
        USING (account_id IS NULL OR account_id = auth.uid() OR public.is_team_member(account_id))
    $sql$;
    EXECUTE $sql$
      CREATE POLICY "Loyalty tiers insert" ON public.loyalty_tiers
        FOR INSERT TO authenticated
        WITH CHECK (account_id IS NOT NULL AND (account_id = auth.uid() OR public.is_team_member(account_id)))
    $sql$;
    EXECUTE $sql$
      CREATE POLICY "Loyalty tiers update" ON public.loyalty_tiers
        FOR UPDATE TO authenticated
        USING (account_id IS NOT NULL AND (account_id = auth.uid() OR public.is_team_member(account_id)))
        WITH CHECK (account_id IS NOT NULL AND (account_id = auth.uid() OR public.is_team_member(account_id)))
    $sql$;
    EXECUTE $sql$
      CREATE POLICY "Loyalty tiers delete" ON public.loyalty_tiers
        FOR DELETE TO authenticated
        USING (account_id IS NOT NULL AND (account_id = auth.uid() OR public.is_team_member(account_id)))
    $sql$;
  END IF;
END $do$;

-- 7. LOCK DOWN `affiliates` (prevent anon PII/financial leak)
DO $do$
BEGIN
  IF to_regclass('public.affiliates') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.affiliates ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Public can view active affiliates" ON public.affiliates$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Active affiliates are publicly readable" ON public.affiliates$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users manage own affiliates" ON public.affiliates$sql$;
    EXECUTE $sql$
      CREATE POLICY "Users manage own affiliates" ON public.affiliates
        FOR ALL TO authenticated
        USING (account_id = auth.uid() OR public.is_team_member(account_id))
        WITH CHECK (account_id = auth.uid() OR public.is_team_member(account_id))
    $sql$;
  END IF;
END $do$;

-- 8. LOCK DOWN `typing_indicators` (remove open anon insert)
DO $do$
BEGIN
  IF to_regclass('public.typing_indicators') IS NOT NULL THEN
    EXECUTE $sql$ALTER TABLE public.typing_indicators ENABLE ROW LEVEL SECURITY$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Allow insert typing indicators" ON public.typing_indicators$sql$;
    EXECUTE $sql$DROP POLICY IF EXISTS "Users manage own typing_indicators" ON public.typing_indicators$sql$;
    EXECUTE $sql$
      CREATE POLICY "Users manage own typing_indicators" ON public.typing_indicators
        FOR ALL TO authenticated
        USING (account_id = auth.uid() OR public.is_team_member(account_id))
        WITH CHECK (account_id = auth.uid() OR public.is_team_member(account_id))
    $sql$;
  END IF;
END $do$;

-- 9. REVOKE PUBLIC EXECUTE ON ALL `increment_referral_credits` OVERLOADS
DO $do$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT p.oid::regprocedure AS sig
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'increment_referral_credits'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn.sig);
  END LOOP;
END $do$;

-- 10. CREATE MISSING `customer_segments` & `segment_customers` TABLES (eliminating dropped exec_sql RPC)
CREATE TABLE IF NOT EXISTS public.customer_segments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  color TEXT DEFAULT '#6366F1',
  icon TEXT DEFAULT 'Users',
  type TEXT DEFAULT 'dynamic',
  is_dynamic BOOLEAN DEFAULT true,
  rules JSONB DEFAULT '{"operator":"AND","conditions":[]}'::jsonb,
  customer_count INTEGER DEFAULT 0,
  last_computed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE public.customer_segments ADD COLUMN IF NOT EXISTS icon TEXT DEFAULT 'Users';
ALTER TABLE public.customer_segments ADD COLUMN IF NOT EXISTS is_dynamic BOOLEAN DEFAULT true;
ALTER TABLE public.customer_segments ADD COLUMN IF NOT EXISTS type TEXT DEFAULT 'dynamic';

CREATE TABLE IF NOT EXISTS public.segment_customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  segment_id UUID NOT NULL REFERENCES public.customer_segments(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  added_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE (segment_id, customer_id)
);

CREATE INDEX IF NOT EXISTS idx_customer_segments_account ON public.customer_segments(account_id);
CREATE INDEX IF NOT EXISTS idx_segment_customers_segment ON public.segment_customers(segment_id);

ALTER TABLE public.customer_segments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.segment_customers ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users manage own customer_segments" ON public.customer_segments;
CREATE POLICY "Users manage own customer_segments" ON public.customer_segments
  FOR ALL TO authenticated
  USING (account_id = auth.uid() OR public.is_team_member(account_id))
  WITH CHECK (account_id = auth.uid() OR public.is_team_member(account_id));

DROP POLICY IF EXISTS "Users manage own segment_customers" ON public.segment_customers;
CREATE POLICY "Users manage own segment_customers" ON public.segment_customers
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.customer_segments s
      WHERE s.id = segment_id
        AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.customer_segments s
      WHERE s.id = segment_id
        AND (s.account_id = auth.uid() OR public.is_team_member(s.account_id))
    )
  );

-- 11. REAL BUSINESS REVIEWS FOR PUBLIC HOMEPAGE (`platform_reviews`)
CREATE TABLE IF NOT EXISTS public.platform_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id UUID NOT NULL REFERENCES public.accounts(id) ON DELETE CASCADE,
  author_name TEXT NOT NULL,
  author_role TEXT DEFAULT 'Store Owner',
  store_name TEXT NOT NULL,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  review_text TEXT NOT NULL CHECK (char_length(review_text) BETWEEN 10 AND 1200),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  approved_at TIMESTAMPTZ,
  UNIQUE (account_id)
);

CREATE INDEX IF NOT EXISTS idx_platform_reviews_status ON public.platform_reviews(status, approved_at DESC);

ALTER TABLE public.platform_reviews ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public reads approved platform_reviews" ON public.platform_reviews;
CREATE POLICY "Public reads approved platform_reviews" ON public.platform_reviews
  FOR SELECT TO anon, authenticated
  USING (status = 'approved');

DROP POLICY IF EXISTS "Merchants read own platform_review" ON public.platform_reviews;
CREATE POLICY "Merchants read own platform_review" ON public.platform_reviews
  FOR SELECT TO authenticated
  USING (account_id = auth.uid());

DROP POLICY IF EXISTS "Merchants submit own platform_review" ON public.platform_reviews;
CREATE POLICY "Merchants submit own platform_review" ON public.platform_reviews
  FOR INSERT TO authenticated
  WITH CHECK (account_id = auth.uid() AND status = 'pending');

DROP POLICY IF EXISTS "Merchants update own pending platform_review" ON public.platform_reviews;
CREATE POLICY "Merchants update own pending platform_review" ON public.platform_reviews
  FOR UPDATE TO authenticated
  USING (account_id = auth.uid())
  WITH CHECK (account_id = auth.uid() AND status = 'pending');
