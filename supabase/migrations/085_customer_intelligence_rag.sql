-- ============================================================================
-- Migration 085: Advanced Customer Intelligence & Customer-Specific RAG
--
-- Extends existing `customer_memories` and `customers` tables (zero duplicate
-- tables) to support:
--   1. Five explicit memory tiers: short_term, long_term, transactional,
--      interaction, behavioral
--   2. Richer preference & behavioral categories (brands, price sensitivity,
--      considered products, repeated questions, buying intent, communication)
--   3. Optional pgvector semantic embeddings on customer_memories + strictly
--      tenant- & customer-isolated similarity search RPC
--   4. Customer-level purchase intent score, level, signals & AI summary
--
-- Rollback:
--   DROP FUNCTION IF EXISTS match_customer_memories(vector, uuid, uuid, int);
--   ALTER TABLE public.customers
--     DROP COLUMN IF EXISTS purchase_intent_score,
--     DROP COLUMN IF EXISTS purchase_intent_level,
--     DROP COLUMN IF EXISTS purchase_intent_signals,
--     DROP COLUMN IF EXISTS ai_profile_summary,
--     DROP COLUMN IF EXISTS intelligence_updated_at;
--   ALTER TABLE public.customer_memories
--     DROP COLUMN IF EXISTS memory_type,
--     DROP COLUMN IF EXISTS source_message_id,
--     DROP COLUMN IF EXISTS metadata;
--   NOTIFY pgrst, 'reload schema';
-- ============================================================================

-- 1. Extend customer_memories with memory_type, metadata, and source_message_id
ALTER TABLE public.customer_memories
  ADD COLUMN IF NOT EXISTS memory_type TEXT NOT NULL DEFAULT 'long_term'
    CHECK (memory_type IN ('short_term', 'long_term', 'transactional', 'interaction', 'behavioral')),
  ADD COLUMN IF NOT EXISTS source_message_id UUID,
  ADD COLUMN IF NOT EXISTS metadata JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Expand allowed categories while preserving all existing migration 082 categories
DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.customer_memories'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%preference_category%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.customer_memories DROP CONSTRAINT %I', c_name);
  END IF;
END $$;

ALTER TABLE public.customer_memories
  ADD CONSTRAINT customer_memories_category_check
  CHECK (category IN (
    'preference_category', 'preference_color', 'preference_size',
    'preference_style', 'preference_budget', 'preference_language',
    'preference_brand', 'price_sensitivity', 'communication_preference',
    'purchase_pattern', 'product_interest', 'considered_product',
    'repeated_question', 'buying_intent', 'unresolved_issue',
    'complaint_history', 'conversation_fact'
  ));

CREATE INDEX IF NOT EXISTS idx_customer_memories_type
  ON public.customer_memories (account_id, customer_id, memory_type, status);

-- 2. Add pgvector embedding column + isolated RPC only if pgvector extension is installed
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') THEN
    EXECUTE 'ALTER TABLE public.customer_memories ADD COLUMN IF NOT EXISTS embedding vector(1536)';
    EXECUTE '
      CREATE OR REPLACE FUNCTION public.match_customer_memories(
        query_embedding vector(1536),
        match_account_id uuid,
        match_customer_id uuid,
        match_limit int DEFAULT 8
      )
      RETURNS TABLE (
        id uuid,
        category text,
        memory_type text,
        memory_key text,
        memory_value text,
        provenance text,
        confidence numeric,
        source text,
        metadata jsonb,
        updated_at timestamptz,
        similarity float
      )
      LANGUAGE sql
      STABLE
      AS $fn$
        SELECT
          cm.id,
          cm.category,
          cm.memory_type,
          cm.memory_key,
          cm.memory_value,
          cm.provenance,
          cm.confidence,
          cm.source,
          cm.metadata,
          cm.updated_at,
          1 - (cm.embedding <=> query_embedding) AS similarity
        FROM public.customer_memories cm
        WHERE cm.account_id = match_account_id
          AND cm.customer_id = match_customer_id
          AND cm.status = ''active''
          AND (cm.expires_at IS NULL OR cm.expires_at > now())
          AND cm.embedding IS NOT NULL
        ORDER BY cm.embedding <=> query_embedding
        LIMIT LEAST(GREATEST(match_limit, 1), 25);
      $fn$;
    ';
  END IF;
END $$;

-- 3. Customer-level Purchase Intent & AI Intelligence Summary
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS purchase_intent_score INTEGER NOT NULL DEFAULT 0
    CHECK (purchase_intent_score >= 0 AND purchase_intent_score <= 100),
  ADD COLUMN IF NOT EXISTS purchase_intent_level TEXT NOT NULL DEFAULT 'none'
    CHECK (purchase_intent_level IN ('none', 'low', 'medium', 'high', 'ready_to_buy')),
  ADD COLUMN IF NOT EXISTS purchase_intent_signals JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS ai_profile_summary TEXT,
  ADD COLUMN IF NOT EXISTS intelligence_updated_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_customers_purchase_intent
  ON public.customers (account_id, purchase_intent_score DESC)
  WHERE purchase_intent_score >= 40;

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
