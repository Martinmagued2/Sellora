# Sellora — Instagram API with Unified Login Architecture

## Overview

Sellora integrates Instagram messaging via Meta's **Instagram API with Unified Login (Facebook Login for Business)** using a Meta Login Configuration ID (`config_id`) configured to issue a **System-User Access Token (SUAT) with Never expiration**.

- **Strict Isolation from Facebook Messenger:** Messenger OAuth (`GET /api/auth/meta-connect?platform=facebook`), Messenger callback handling, Messenger columns (`facebook_page_id`, `facebook_access_token`, `facebook_connected`), and Messenger webhooks (`/api/webhooks/facebook`) remain completely separate and unmodified.
- **No Facebook Page Requirement:** Instagram Unified Login discovers authorized Instagram Professional Accounts strictly via `GET /me/assigned_instagram_accounts`. If empty, it captures structured diagnostics and fails explicitly without silently falling back to an unrelated account.

---

## OAuth Flow & SUAT Token Handling

1. **Initiate (`GET /api/auth/meta-connect?platform=instagram`)**
   - Verifies the authenticated Supabase session and resolves the workspace `accountId`.
   - Generates an HMAC-SHA256 signed, 15-minute TTL `state` token (`ig1.<payload>.<sig>`) and stores its random nonce in an `HttpOnly`, `SameSite=Lax` cookie (`sellora_ig_oauth_state`).
   - Redirects to `https://www.facebook.com/v25.0/dialog/oauth` with:
     - `client_id` (`META_APP_ID` = `1334725352095579`)
     - `config_id` (`META_INSTAGRAM_CONFIG_ID` = `1168347745587985`)
     - `redirect_uri` (`META_INSTAGRAM_REDIRECT_URI` = `https://www.sellorachat.com/api/auth/meta-callback`)
     - `response_type=code`
     - `override_default_response_type=true`
     - `state`

2. **Callback (`GET /api/auth/meta-callback`)**
   - Detects `ig1.` signed state and routes to the isolated Instagram Unified Login handler.
   - Verifies HMAC signature, expiration, cookie nonce, authenticated user session, and workspace membership.
   - Exchanges `code` at `GET https://graph.facebook.com/v25.0/oauth/access_token` using `META_APP_ID`, `META_APP_SECRET`, and the exact `redirect_uri`.
   - Inspects the returned token via `/debug_token` and validates with `validateSystemUserAccessToken()`:
     - Must have `is_valid === true`.
     - Must have `type === "SYSTEM_USER"` and Never expiration (`expires_at === 0` or `null`).
     - Must include `instagram_basic` and `instagram_manage_messages`.
     - **Preserved as-is:** Never invokes `fb_exchange_token` or a 60-day refresh loop.
     - **Explicit error handling:** Unexpected token types (`USER`, `PAGE`) or expiring tokens are explicitly rejected with `unexpected_token_type` / `unexpected_expiring_token` and recorded in `meta_oauth_debug`.

3. **Account Discovery (`/me/assigned_instagram_accounts`)**
   - Calls `GET https://graph.facebook.com/v25.0/me/assigned_instagram_accounts?fields=id,username,name,profile_picture_url`.
   - If empty or errored, diagnoses `tokenType`, `grantedScopes`, `missingPermissions`, `hasBusinessManagement`, `granularTargetIds`, and `/me?fields=id,name,client_business_id`, writes safe diagnostics to `meta_oauth_debug`, and fails explicitly (`no_assigned_instagram_accounts`). Never silently falls back to an unrelated account.

4. **Persistence & Database Semantics (`supabase/migrations/080_instagram_account_id.sql`)**
   - Canonical column: `accounts.instagram_account_id` (stores the Instagram Professional Account ID, e.g., `17841433154794588`).
   - Backward-compatible mirror: `accounts.instagram_page_id` is mirrored so legacy readers continue functioning with zero downtime (and pre-migration environments fall back cleanly).
   - `accounts.facebook_page_id` is never modified.
   - Token is encrypted at rest via `encryptToken()`.

5. **Webhook Subscription Verification (Read-Only)**
   - `/{igAccountId}/subscribed_apps` on `graph.facebook.com` is **read-only**.
   - App-level webhook fields (`messages`, `messaging_postbacks`, `messaging_seen`) are configured in **Meta App Dashboard → Instagram / Webhooks**.
   - Account-level webhook delivery is enabled via the **Webhook Subscription** toggle on the Instagram account in **Meta App Dashboard → Instagram → API setup**.
   - Sellora performs a read-only `GET https://graph.facebook.com/v25.0/{igAccountId}/subscribed_apps` check during callback for diagnostics only (never sends an unsupported `POST` and never disables existing subscriptions).

---

## Webhooks & Messaging

- **Endpoint:** `https://www.sellorachat.com/api/webhooks/instagram`
- **Verification:** `GET` validates `hub.verify_token` against `META_WEBHOOK_VERIFY_TOKEN`.
- **Signature Validation:** `POST` validates `x-hub-signature-256` with HMAC-SHA256 using `META_APP_SECRET`.
- **Supported Events:** `messages` (text, media, story replies; skips `is_echo` and `is_deleted`), `messaging_postbacks`, and `messaging_seen` (`read` acknowledged cleanly with HTTP `200`).
- **Deduplication:** Atomic idempotency via `claimWebhookEvent` using `event.messageId` or deterministic event keys.
- **Account Routing:** Queries `instagram_account_id` first, then `instagram_page_id` (legacy `facebook_page_id` fallback only if unmatched).
- **Outgoing Replies:** `POST https://graph.facebook.com/v25.0/{igAccountId}/messages` with `Authorization: Bearer <decrypted_suat_token>` (both AI processor and `/api/messages/send` decrypt tokens before sending).

---

## Required Environment Variables

| Variable | Required | Value / Purpose |
|---|---|---|
| `META_APP_ID` / `NEXT_PUBLIC_META_APP_ID` | Yes (existing) | Meta App ID (`1334725352095579`) |
| `META_APP_SECRET` | Yes (existing) | Meta App Secret (server-only) |
| `META_INSTAGRAM_CONFIG_ID` | **New (Required)** | Meta Instagram Unified Login Configuration ID (`1168347745587985`) |
| `META_INSTAGRAM_REDIRECT_URI` | Optional (Recommended) | `https://www.sellorachat.com/api/auth/meta-callback` |
| `META_OAUTH_STATE_SECRET` | Optional | Dedicated HMAC secret for OAuth `state` signing (falls back to `META_APP_SECRET`) |
| `META_WEBHOOK_VERIFY_TOKEN` | Yes (existing) | Webhook verification token configured in Meta Developer Dashboard |
| `TOKEN_ENCRYPTION_KEY` | Recommended (existing) | 32-byte key for AES-256-GCM token encryption at rest |
