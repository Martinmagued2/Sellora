-- ============================================================================
-- Migration 080: Add canonical `instagram_account_id` column to `accounts`
--
-- Purpose:
--   Clearly distinguish the Instagram Professional Account ID (e.g.
--   `17841433154794588`) used by Meta's Instagram API with Unified Login from
--   Facebook Page IDs (`facebook_page_id`).
--
-- Backward Compatibility:
--   - Adds `instagram_account_id TEXT` safely with `IF NOT EXISTS`.
--   - Backfills existing `instagram_page_id` values into `instagram_account_id`.
--   - Retains `instagram_page_id` as a mirrored legacy column so existing
--     queries, analytics, and integrations continue working with zero downtime.
--   - NEVER modifies Messenger's `facebook_page_id` or `facebook_access_token`.
--
-- Rollback (if ever needed):
--   DROP INDEX IF EXISTS idx_accounts_instagram_account_id;
--   ALTER TABLE accounts DROP COLUMN IF EXISTS instagram_account_id;
-- ============================================================================

ALTER TABLE accounts
  ADD COLUMN IF NOT EXISTS instagram_account_id TEXT;

-- Backfill existing Instagram Professional Account IDs from legacy column
UPDATE accounts
SET instagram_account_id = instagram_page_id
WHERE instagram_account_id IS NULL
  AND instagram_page_id IS NOT NULL;

-- Partial index for fast, tenant-isolated Instagram webhook routing
CREATE INDEX IF NOT EXISTS idx_accounts_instagram_account_id
  ON accounts (instagram_account_id)
  WHERE instagram_account_id IS NOT NULL;

COMMENT ON COLUMN accounts.instagram_account_id IS
  'Canonical Instagram Professional Account ID (e.g. 17841433154794588) authorized via Meta Instagram Unified Login.';
