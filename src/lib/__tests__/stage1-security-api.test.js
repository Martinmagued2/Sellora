import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";

// Mock auth, team-auth, qstash, security-logger, and supabase-js
const mockGetAuthUser = vi.fn();
const mockResolveEffectiveAccount = vi.fn();
const mockPublishJob = vi.fn();
const mockLogSecurityEvent = vi.fn();
const mockResetWebhookEventForReplay = vi.fn();
const mockSupabaseFrom = vi.fn();

vi.mock("@/lib/auth-helper", () => ({
  getAuthUser: (...args) => mockGetAuthUser(...args),
}));

vi.mock("@/lib/team-auth", () => ({
  resolveEffectiveAccount: (...args) => mockResolveEffectiveAccount(...args),
}));

vi.mock("@/lib/queue/qstash", () => ({
  publishJob: (...args) => mockPublishJob(...args),
  isQStashConfigured: () => false,
}));

vi.mock("@/lib/security-logger", () => ({
  logSecurityEvent: (...args) => mockLogSecurityEvent(...args),
}));

vi.mock("@/lib/webhooks/event-claim", () => ({
  resetWebhookEventForReplay: (...args) => mockResetWebhookEventForReplay(...args),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (...args) => mockSupabaseFrom(...args),
  }),
}));

describe("Stage 1 Final Validation — Migration 079 Security & Schema", () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), "supabase/migrations/079_core_foundations.sql"),
    "utf8"
  );

  it("enables RLS on all 3 new tables and checks invite_status='accepted' + NULL/active status", () => {
    expect(sql).toContain("ALTER TABLE public.subscription_payment_requests ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.webhook_events ENABLE ROW LEVEL SECURITY");
    expect(sql).toContain("ALTER TABLE public.job_runs ENABLE ROW LEVEL SECURITY");
    const matches = sql.match(/tm\.invite_status = 'accepted'/g) || [];
    expect(matches.length).toBe(3);
  });

  it("hardens SECURITY DEFINER RPC with search_path and REVOKE FROM PUBLIC, anon, authenticated", () => {
    expect(sql).toContain("SET search_path = public");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.claim_webhook_event");
    expect(sql).toContain("FROM PUBLIC, anon, authenticated");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.claim_webhook_event");
    expect(sql).toContain("TO service_role");
  });
});

describe("Stage 1 Final Validation — Recovery Endpoint RBAC & Isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLogSecurityEvent.mockResolvedValue();
  });

  it("rejects unauthenticated requests with 401 and agent role with 403", async () => {
    const { GET, POST } = await import("@/app/api/integrations/recover/route");

    mockGetAuthUser.mockResolvedValue(null);
    const unauthRes = await GET(new Request("http://localhost/api/integrations/recover"));
    expect(unauthRes.status).toBe(401);

    mockGetAuthUser.mockResolvedValue({ id: "agent-1" });
    mockResolveEffectiveAccount.mockResolvedValue({ effectiveAccountId: "owner-1", role: "agent" });
    const agentGet = await GET(new Request("http://localhost/api/integrations/recover"));
    expect(agentGet.status).toBe(403);

    const agentPost = await POST(
      new Request("http://localhost/api/integrations/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: "evt-1", action: "replay" }),
      })
    );
    expect(agentPost.status).toBe(403);
  });

  it("blocks cross-tenant or already-completed event replay with 404 and logs audit event on valid replay", async () => {
    const { POST } = await import("@/app/api/integrations/recover/route");
    mockGetAuthUser.mockResolvedValue({ id: "owner-1" });
    mockResolveEffectiveAccount.mockResolvedValue({ effectiveAccountId: "owner-1", role: "owner" });

    // Cross-tenant or completed event → resetWebhookEventForReplay returns null
    mockResetWebhookEventForReplay.mockResolvedValueOnce(null);
    const denied = await POST(
      new Request("http://localhost/api/integrations/recover", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId: "other-tenant-evt", action: "replay" }),
      })
    );
    expect(denied.status).toBe(404);

    // Valid failed/dead_letter event replay succeeds once; concurrent second attempt gets null -> 404
    mockResetWebhookEventForReplay
      .mockResolvedValueOnce({ id: "evt-dlq-1", provider: "whatsapp" })
      .mockResolvedValueOnce(null);
    mockPublishJob.mockResolvedValue({ queued: false, reason: "qstash_not_configured" });

    const [r1, r2] = await Promise.all([
      POST(
        new Request("http://localhost/api/integrations/recover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ eventId: "evt-dlq-1", action: "replay" }),
        })
      ),
      POST(
        new Request("http://localhost/api/integrations/recover", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ eventId: "evt-dlq-1", action: "replay" }),
        })
      ),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(404);
    expect(mockLogSecurityEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: "dlq_event_replayed" })
    );
  });
});

describe("Stage 1 Final Validation — InstaPay Billing & Public Checkout Security", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("blocks non-owner InstaPay billing request with 403 and ignores client-tampered amount_egp", async () => {
    const { POST } = await import("@/app/api/billing/instapay-request/route");

    mockGetAuthUser.mockResolvedValue({ id: "admin-1" });
    mockResolveEffectiveAccount.mockResolvedValue({ effectiveAccountId: "owner-1", role: "admin" });
    const forbidden = await POST(
      new Request("http://localhost/api/billing/instapay-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ plan: "pro", billing_cycle: "monthly", transaction_ref: "IP123456" }),
      })
    );
    expect(forbidden.status).toBe(403);

    // Owner submits tampered amount_egp = 1 — server must insert authoritative 2499 with status='pending_review'
    let insertedRow = null;
    mockGetAuthUser.mockResolvedValue({ id: "owner-1" });
    mockResolveEffectiveAccount.mockResolvedValue({ effectiveAccountId: "owner-1", role: "owner" });
    mockSupabaseFrom.mockReturnValue({
      insert: (row) => {
        insertedRow = row;
        return {
          select: () => ({
            single: async () => ({ data: { id: "req-1", ...row }, error: null }),
          }),
        };
      },
    });

    const res = await POST(
      new Request("http://localhost/api/billing/instapay-request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          plan: "pro",
          billing_cycle: "monthly",
          amount_egp: 1, // tampered!
          status: "approved", // tampered!
          transaction_ref: "IP-998877",
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(insertedRow.amount_egp).toBe(2499);
    expect(insertedRow.status).toBe("pending_review");
  });

  it("rejects non-UUID orderId on public checkout with 400", async () => {
    const { GET } = await import("@/app/api/orders/public-checkout/route");
    const res = await GET(new Request("http://localhost/api/orders/public-checkout?orderId=not-a-uuid"));
    expect(res.status).toBe(400);
  });
});
