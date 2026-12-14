# Sellora — Multi-Agent AI Architecture

## End-to-End Message Lifecycle

```
Customer Message (WhatsApp / Instagram / Messenger / Telegram / Email)
  → Channel Webhook (HMAC signature + atomic event claim)
  → Shared Message Processor (`src/lib/channels/processor.js`)
  → Hybrid Agent Router (`src/lib/ai/router.js`)
      ├─ Deterministic Fast-Path (0 LLM calls, <1ms):
      │    • security_refusal (prompt injection / data exfiltration) → Immediate localized refusal
      │    • human_escalation (explicit human request / legal threat) → Real escalation workflow
      │    • support (damaged / wrong item / refund / billing / 3+ repeated unresolved)
      │    • order_tracking (order number / delivery status)
      │    • sales (catalog / price / variant / coupon / checkout)
      │    • general (greetings / thank-yous)
      └─ Lightweight LLM Fallback (Pro+, ambiguous or subtle off-topic queries)
           • off_topic → Immediate localized business-only refusal
  → Shared Business Context (`src/lib/ai/context.js`)
      • Single parallel, tenant-isolated (`account_id`) DB fetch
      • 60s TTL cache for static merchant config (policies, FAQs, haggle rules)
      • Always-fresh dynamic fetch for customer profile, verified orders, live stock
      • Sanitized untrusted text + agent-scoped context sizing
  → Specialized Agent (`src/lib/ai/agents.js`) + Least-Privilege Tools (`src/lib/ai/tools.js`)
      • Sales Agent: Read catalog/coupons/orders + Write `create_order` (confirmed + idempotent)
      • Support Agent: Read policies/FAQs/KB/orders/products + Write `record_support_issue`
      • Order Tracker Agent: Strictly Read-Only (`get_customer_orders`, `get_order_status`, `search_faq`, `search_knowledge_base`)
  → Output Security Inspection (`src/lib/ai/security.js`)
      • Redacts credentials/tokens (`enc:v1:`, `sk-`, `EAA...`, JWTs)
      • Blocks system prompt leakage
      • Blocks fabricated order confirmations if `create_order` failed
      • Sanitizes unauthorized refund promises
  → Real Escalation Workflow (`src/lib/ai/reply-helpers.js`)
      • Deduplicated conversation pause (`ai_paused=true`, `status='needs_attention'`)
      • Persistent `conversation_events` record with urgency, category, agent, context
      • Merchant notification via `notify()` — never claims notified unless verified
  → Channel Delivery → Customer
```

## Key Security Controls (Code-Enforced)

1. **Tenant Isolation:** Every tool and context query filters by server-supplied `accountId`; cross-tenant debug queries are eliminated.
2. **Customer Privacy:** `get_order_status` and `get_customer_orders` enforce BOTH `account_id = accountId` AND `customer_id = customerId` (failing closed if `customerId` is missing).
3. **Order & Payment Safety:** `create_order` requires `confirmed: true`, validates live variant prices/stock server-side, prevents duplicate orders within a 3-minute idempotency window, and uses atomic conditional coupon increments.
4. **Prompt Injection Defense:** Customer messages are screened by `detectPromptInjection()`; product descriptions, FAQs, KB chunks, and customer notes are sanitized by `sanitizeUntrustedData()`.
5. **ReDoS Prevention:** `search_knowledge_base` escapes all regex metacharacters before matching.
6. **Least Privilege:** Order Tracker has strictly read-only tools; Support cannot create orders; merchant personality settings cannot override security, scope, or confirmation rules.
