-- ============================================================================
-- Migration 081: Ensure Instagram Unified Login metadata columns on `accounts`
--
-- Purpose:
--   Add missing `instagram_handle` column to `accounts` (previously only on
--   `stores` via migration 041) and idempotently ensure `instagram_account_id`
--   from migration 080 exists, then reload the PostgREST schema cache.
--
-- Safety & Backward Compatibility:
--   - Uses `ADD COLUMN IF NOT EXISTS` (idempotent, non-destructive).
--   - Preserves all existing Messenger (`facebook_*`), WhatsApp (`whatsapp_*`),
--     Telegram (`telegram_*`), and legacy `instagram_page_id` data.
--   - Does NOT modify or drop any existing columns or rows.
--
-- Rollback:
--   -- To roll back only `instagram_handle` (preserving migration 080's `instagram_account_id`):
--   --   ALTER TABLE accounts DROP COLUMN IF EXISTS instagram_handle;
--   --   NOTIFY pgrst, 'reload schema';
--   --
--   -- To roll back all objects created by migrations 080 and 081:
--   --   DROP INDEX IF EXISTS idx_accounts_instagram_account_id;
--   --   ALTER TABLE accounts DROP COLUMN IF EXISTS instagram_handle;
--   --   ALTER TABLE accounts DROP COLUMN IF EXISTS instagram_account_id;
--   --   NOTIFY pgrst, 'reload schema';
-- ============================================================================

ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS instagram_account_id TEXT,
  ADD COLUMN IF NOT EXISTS instagram_handle TEXT;

-- Idempotent backfill of canonical instagram_account_id from legacy column
UPDATE accounts
SET instagram_account_id = instagram_page_id
WHERE instagram_account_id IS NULL
  AND instagram_page_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_accounts_instagram_account_id
  ON accounts (instagram_account_id)
  WHERE instagram_account_id IS NOT NULL;

COMMENT ON COLUMN accounts.instagram_account_id IS
  'Canonical Instagram Professional Account ID (e.g. 17841433154794588) authorized via Meta Instagram Unified Login.';

COMMENT ON COLUMN accounts.instagram_handle IS
  'Connected Instagram Professional account username/handle (e.g. @shop__sellora).';

-- Reload Supabase PostgREST schema cache so new columns are visible immediately
NOTIFY pgrst, 'reload schema';
