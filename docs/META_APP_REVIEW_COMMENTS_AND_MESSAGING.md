# Sellora — Meta App Review Preparation (Messaging + Comment Management)

**App Name:** Sellora  
**Meta App ID:** `1334725352095579`  
**Website:** `https://www.sellorachat.com`  
**Data Deletion Instructions:** `https://www.sellorachat.com/data-deletion`  
**Privacy Policy:** `https://www.sellorachat.com/privacy`  
**Instagram Unified Login Config ID (Existing DM Flow):** `1168347745587985`  
**Graph API Version:** `v25.0` (`https://graph.facebook.com/v25.0`)

---

## 1. Six-Dimension Meta Permission & Readiness Matrix

> All unverified statuses default to `Not verified`. A permission appearing in OAuth scopes does **not** mean Meta has approved Advanced Access.

| Platform | Permission | Exact Feature & Endpoint | 1. In OAuth / Config | 2. Granted on Token (`/debug_token`) | 3. Access Level | 4. App Review | 5. App Mode | 6. External-Account Live Test |
|---|---|---|---|---|---|---|---|---|
| **IG** | `instagram_basic` | Account discovery (`GET /me/assigned_instagram_accounts`) & comment metadata (`GET /{ig-comment-id}`) | `Not verified` (verify in `1168347745587985`) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |
| **IG** | `instagram_manage_messages` | Receive/send IG DMs (`POST /{ig-id}/messages`) + gated Private Replies | `Not verified` (verify in `1168347745587985`) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |
| **IG** | `instagram_manage_comments` | IG `comments` webhook, read (`GET /{ig-comment-id}`), public reply (`POST /{ig-comment-id}/replies`), hide/unhide (`POST /{ig-comment-id}`), delete (`DELETE /{ig-comment-id}`) | `Not verified` (add to opt-in comments config) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |
| **FB** | `pages_show_list` | List merchant's Facebook Pages (`GET /me/accounts`) | Verified in repo (`meta-connect/route.js`) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |
| **FB** | `pages_manage_metadata` | Subscribe Page to Messenger & `feed` webhooks (`POST /{page-id}/subscribed_apps`, `GET /{page-id}/subscribed_apps`) | Verified in repo (`meta-connect/route.js`) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |
| **FB** | `pages_messaging` | Receive/send Messenger DMs + 1x Page Comment Private Replies (`POST /{page-id}/messages` with `recipient.comment_id`) | Verified in repo (`meta-connect/route.js`) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |
| **FB** | `pages_read_engagement` | Read Page posts, engagement context, and `can_reply_privately` (`GET /{comment-id}`) | Verified in repo (`meta-connect/route.js`) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |
| **FB** | `pages_read_user_content` | Read user-authored comments on merchant Page posts (`feed` webhook + `GET /{comment-id}`) | Opt-in (`enable_comments=1` + `ENABLE_META_COMMENTS_OAUTH=true`) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |
| **FB** | `pages_manage_engagement` | Public reply as Page (`POST /{comment-id}/comments`), hide/unhide (`POST /{comment-id}`), delete (`DELETE /{comment-id}`) | Opt-in (`enable_comments=1` + `ENABLE_META_COMMENTS_OAUTH=true`) | `Not verified` | `Not verified` | `Not verified` | `Not verified` | `Not verified` |

---

## 2. Manual Meta Developer Dashboard & Deployment Steps Required Before Live Testing

1. **Apply Database Migration:** Run `supabase/migrations/083_social_comments.sql` in Supabase SQL Editor (after verifying on staging).
2. **Environment Variables (Vercel):**
   - `ENABLE_META_COMMENTS_OAUTH=true` (enables the isolated opt-in "Enable FB/IG Comments" reconnect buttons without affecting existing DM connections).
   - `META_INSTAGRAM_COMMENTS_CONFIG_ID=<optional-separate-config-id>` (or add `instagram_manage_comments` to your Meta Login Configuration after verifying).
   - `CRON_COMMENTS_SECRET=<high-entropy-random-secret>` (used exclusively in `Authorization: Bearer` header by `cron-job.org`).
   - `ENABLE_INSTAGRAM_PRIVATE_REPLIES=false` (keep `false` until Blocking Question Q1 — SUAT `POST /{ig-id}/messages` vs Page Token `POST /{page-id}/messages` — is verified on a live test comment on `shop__sellora`).
   - `PRIVATE_REPLY_LEASE_SECONDS=120` (confirm strictly exceeds your Vercel plan's effective `maxDuration` + 30s safety margin).
3. **Meta App Dashboard Webhooks:**
   - Under **Instagram** object → subscribe **`comments`** (leave `live_comments` unsubscribed).
   - Under **Page** object → ensure **`feed`** is subscribed alongside `messages`, `messaging_postbacks`, `message_deliveries`, `message_reads`.
4. **cron-job.org Configuration (External Scheduler — No Vercel Cron):**
   - Job 1: `POST https://www.sellorachat.com/api/internal/comments/recover-leases` every 5 minutes (`Authorization: Bearer <CRON_COMMENTS_SECRET>`).
   - Job 2: `POST https://www.sellorachat.com/api/internal/comments/reconcile-conflicts` every 15 minutes (`Authorization: Bearer <CRON_COMMENTS_SECRET>`).
5. **Reconnect Test Accounts:**
   - Reconnect Facebook Page via `/api/auth/meta-connect?platform=facebook&enable_comments=1`.
   - Reconnect `shop__sellora` (`17841433154794588`) via `/api/auth/meta-connect?platform=instagram&enable_comments=1`.

---

## 3. Reviewer Demonstration Test Plan (12 Steps)

1. Sign in to Sellora at `https://www.sellorachat.com/login` using the provided reviewer credentials.
2. Navigate to **Dashboard → Settings → Channels** and connect an Instagram Professional Account (`shop__sellora`).
3. Connect a Facebook Page with `MODERATE`, `MESSAGING`, and `MANAGE` tasks.
4. Send a test Instagram DM from a test user account → verify receipt and reply in **Dashboard → Inbox (DMs)**.
5. Send a test Facebook Messenger message → verify receipt and reply in **Dashboard → Inbox (DMs)**.
6. Open an eligible standard Instagram Feed post on the connected Professional account.
7. Open an eligible Facebook Page post on the connected Page.
8. Leave a public comment (e.g., `"How much is this?"`) on both posts.
9. Open **Dashboard → Inbox → Comments** and observe both comments ingested with **Public Comment** badges and AI classification.
10. Publish a public reply to both comments from Sellora and confirm the replies appear publicly on Instagram and Facebook.
11. (Owner/Admin account) Demonstrate explicit **Hide**, **Unhide**, and **Delete** (with confirmation dialog) on a test comment.
12. Demonstrate an eligible 1x **Private Reply** on a Facebook Page comment (and Instagram once Q1 is live-verified) and confirm delivery in Messenger / Instagram Direct.

---

## 4. Per-Permission Screen-Recording Checklist

- **`instagram_basic` + `instagram_manage_messages`:** Record connecting Instagram account in Settings, receiving an incoming IG DM in Sellora Inbox, and sending a reply visible in Instagram Direct.
- **`instagram_manage_comments`:** Record a comment posted on an IG Feed post, appearing in Sellora **Inbox → Comments**, publishing a public reply visible on IG, and hiding/unhiding a comment.
- **`pages_show_list` + `pages_manage_metadata` + `pages_messaging`:** Record connecting a Facebook Page, receiving a Messenger message, replying from Sellora, and sending a 1x Private Reply to a Page comment.
- **`pages_read_user_content` + `pages_read_engagement` + `pages_manage_engagement`:** Record a comment posted on a Facebook Page post, appearing in Sellora **Inbox → Comments**, publishing a public reply as the Page, and hiding/deleting the comment.
