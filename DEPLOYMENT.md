# Sellora — Production Deployment & Operations Guide

## 1. Runtime Requirements
- **Node.js**: 20.9+ (LTS recommended)
- **Framework**: Next.js 16.2.4 (App Router + `src/proxy.js` request proxy)
- **Database & Auth**: Supabase (PostgreSQL + RLS + pgvector + Storage)
- **Hosting**: Vercel (recommended — `vercel.json` configures all 6 scheduled cron jobs)

---

## 2. Required Environment Variables

### Core Platform (Required)
| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon/public key |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-side service role key (never expose to client) |
| `NEXT_PUBLIC_APP_URL` | Canonical production URL (e.g. `https://sellorachat.com`) |
| `TOTP_ENCRYPTION_KEY` | Dedicated 32+ char secret for AES-256-GCM 2FA TOTP encryption |
| `TOKEN_ENCRYPTION_KEY` | Dedicated 32+ char secret for OAuth/channel token encryption at rest |
| `CRON_SECRET` | Bearer secret protecting Vercel Cron routes |

### Multi-Agent AI & Copilot (At least one required)
| Variable | Purpose |
| --- | --- |
| `GROQ_API_KEY` (or `GROQ_API_KEYS`) | Fast tier & routing (`llama-3.3-70b-versatile`) |
| `GOOGLE_GENERATIVE_AI_API_KEY` (or `GOOGLE_API_KEYS`) | Smart & Premium tiers (`gemini-2.0-flash`, `gemini-2.5-flash`) |
| `OPENAI_API_KEY` | Optional fallback + RAG `text-embedding-3-small` embeddings |
| `OPENROUTER_API_KEY` | Optional additional failover provider |

### Messaging Integrations (Meta / WhatsApp / Instagram / Facebook / Telegram)
| Variable | Purpose |
| --- | --- |
| `META_APP_ID` | Meta Developer App ID |
| `META_APP_SECRET` | Meta App Secret (used for HMAC-SHA256 `x-hub-signature-256` verification) |
| `META_WEBHOOK_VERIFY_TOKEN` | Webhook verification token for IG / FB / WA |
| `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | Optional dedicated WhatsApp verify token |

**Meta App Dashboard Requirements (External Approval):**
1. Subscribe webhook endpoints:
   - `/api/webhooks/instagram` (`messages`, `messaging_postbacks`, `message_deliveries`, `message_reads`)
   - `/api/webhooks/facebook` (`messages`, `messaging_postbacks`, `message_deliveries`, `message_reads`)
   - `/api/webhooks/whatsapp` (`messages`)
2. Required Meta permissions for production (non-tester) accounts:
   - `pages_show_list`, `pages_messaging`, `pages_read_engagement`, `pages_manage_metadata`
   - `instagram_basic`, `instagram_manage_messages`, `business_management`
   - `whatsapp_business_management`, `whatsapp_business_messaging`
3. Instagram account MUST be a Professional (Business/Creator) account linked to a Facebook Page, with "Allow Access to Messages" enabled in Instagram settings.

### E-Commerce (Shopify)
| Variable | Purpose |
| --- | --- |
| `SHOPIFY_API_KEY` | Shopify Partner App client ID |
| `SHOPIFY_API_SECRET` | Shopify Partner App secret (OAuth + Webhook HMAC-SHA256) |
| `SHOPIFY_TOKEN_ENCRYPTION_KEY` | Optional dedicated key for Shopify token encryption |

### Subscription & Order Billing (Paymob)
| Variable | Purpose |
| --- | --- |
| `PAYMOB_API_KEY` | Paymob account API key |
| `PAYMOB_INTEGRATION_ID` | Paymob card/wallet integration ID |
| `PAYMOB_IFRAME_ID` | Paymob checkout iframe ID |
| `PAYMOB_HMAC_SECRET` | Paymob SHA-512 webhook HMAC secret (required — webhooks reject unsigned payloads) |

Configure Paymob transaction processed webhook URL to:
`https://<your-domain>/api/payments/webhook/paymob`

### Email & Distributed Rate Limiting
| Variable | Purpose |
| --- | --- |
| `RESEND_API_KEY` | Resend API key for transactional & notification emails |
| `UPSTASH_REDIS_REST_URL` | Optional Upstash Redis REST URL for global serverless rate limiting |
| `UPSTASH_REDIS_REST_TOKEN` | Optional Upstash Redis REST token |

---

## 3. Database Setup
1. Execute `supabase/schema.sql` in the Supabase SQL Editor.
2. Execute `supabase/migrations/PRODUCTION_SETUP.sql` and incremental migrations in order (`001` through `078`).
3. Verify RLS policies are enabled on all tenant tables (`accounts`, `customers`, `conversations`, `messages`, `products`, `orders`, `payments`, `automation_flows`, `knowledge_documents`, `notifications`).

---

## 4. Verification Commands Before Deploying
```bash
npm test              # Vitest unit & integration test suite
npx tsc --noEmit      # TypeScript check
npm run lint          # ESLint check
npm run build         # Next.js 16 production build
```
