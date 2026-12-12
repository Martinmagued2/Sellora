import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import crypto from "crypto";
import {
  META_GRAPH_BASE,
  INSTAGRAM_STATE_COOKIE,
  INSTAGRAM_WEBHOOK_FIELDS,
  createInstagramOAuthState,
  verifyInstagramOAuthState,
  isInstagramUnifiedState,
  buildInstagramUnifiedLoginUrl,
  exchangeInstagramCodeForToken,
  validateSystemUserAccessToken,
  discoverAssignedInstagramAccounts,
  checkInstagramWebhookSubscription,
  persistInstagramConnection,
} from "@/lib/instagram/unified-login";
import {
  sendMessage,
  parseInstagramWebhook,
  parseFacebookWebhook,
} from "@/lib/channels/meta";

// ─── Shared Mocks for Route Handler Tests ───
const mockCookieGet = vi.fn();
const mockCookieGetAll = vi.fn(() => []);
const mockHeadersGet = vi.fn();
const mockAuthGetUser = vi.fn();
const mockProcessIncomingMessage = vi.fn();
const mockClaimWebhookEvent = vi.fn();
const mockCompleteWebhookEvent = vi.fn();
const mockFailWebhookEvent = vi.fn();
const mockLogSecurityEvent = vi.fn();

let supabaseTableHandlers = {};
function makeSupabaseQuery(table) {
  const state = { table, op: null, payload: null, filters: [] };
  const chain = {
    select: vi.fn(() => {
      if (!state.op) state.op = "select";
      return chain;
    }),
    update: vi.fn((payload) => {
      state.op = "update";
      state.payload = payload;
      return chain;
    }),
    insert: vi.fn((payload) => {
      state.op = "insert";
      state.payload = payload;
      return Promise.resolve({ data: null, error: null });
    }),
    eq: vi.fn((col, val) => {
      state.filters.push(["eq", col, val]);
      return chain;
    }),
    neq: vi.fn((col, val) => {
      state.filters.push(["neq", col, val]);
      return chain;
    }),
    maybeSingle: vi.fn(() => {
      const handler = supabaseTableHandlers[table];
      return Promise.resolve(handler ? handler(state) : { data: null, error: null });
    }),
    single: vi.fn(() => {
      const handler = supabaseTableHandlers[table];
      return Promise.resolve(handler ? handler(state) : { data: null, error: null });
    }),
    then: (resolve) => {
      const handler = supabaseTableHandlers[table];
      return Promise.resolve(handler ? handler(state) : { data: [], error: null }).then(resolve);
    },
  };
  return chain;
}

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: mockCookieGet,
    getAll: mockCookieGetAll,
  })),
  headers: vi.fn(async () => ({
    get: mockHeadersGet,
  })),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: vi.fn(() => ({
    auth: { getUser: mockAuthGetUser },
  })),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: vi.fn(() => ({
    from: vi.fn((table) => makeSupabaseQuery(table)),
  })),
}));

vi.mock("@/lib/channels/processor", () => ({
  processIncomingMessage: (...args) => mockProcessIncomingMessage(...args),
}));

vi.mock("@/lib/webhooks/event-claim", () => ({
  claimWebhookEvent: (...args) => mockClaimWebhookEvent(...args),
  completeWebhookEvent: (...args) => mockCompleteWebhookEvent(...args),
  failWebhookEvent: (...args) => mockFailWebhookEvent(...args),
}));

vi.mock("@/lib/security-logger", () => ({
  logSecurityEvent: (...args) => mockLogSecurityEvent(...args),
}));

vi.mock("@/lib/team-auth", () => ({
  resolveEffectiveAccount: vi.fn(async (user) => ({ effectiveAccountId: user.id })),
  canAccessAccount: vi.fn(async () => true),
}));

import { GET as metaConnectGET } from "@/app/api/auth/meta-connect/route";
import { GET as metaCallbackGET } from "@/app/api/auth/meta-callback/route";
import { GET as igWebhookGET, POST as igWebhookPOST } from "@/app/api/webhooks/instagram/route";

const TEST_APP_ID = "1334725352095579";
const TEST_APP_SECRET = "test_meta_app_secret_do_not_use_in_prod";
const TEST_CONFIG_ID = "1168347745587985";
const TEST_REDIRECT_URI = "https://www.sellorachat.com/api/auth/meta-callback";
const TEST_IG_ID = "17841433154794588";
const TEST_IG_USERNAME = "shop__sellora";

describe("Instagram Unified Login — OAuth State & Authorization URL", () => {
  it("generates and validates a signed CSRF state token with nonce and expiry", () => {
    const now = 1_700_000_000_000;
    const { state, nonce } = createInstagramOAuthState({
      accountId: "acct-123",
      userId: "user-123",
      now,
      secret: TEST_APP_SECRET,
    });

    expect(isInstagramUnifiedState(state)).toBe(true);
    expect(isInstagramUnifiedState("facebook_acct-123")).toBe(false);

    const verified = verifyInstagramOAuthState(state, {
      expectedNonce: nonce,
      now: now + 60_000,
      secret: TEST_APP_SECRET,
    });
    expect(verified.valid).toBe(true);
    expect(verified.accountId).toBe("acct-123");
    expect(verified.userId).toBe("user-123");
    expect(verified.platform).toBe("instagram");
  });

  it("rejects tampered signatures, expired states, and mismatched nonces", () => {
    const now = 1_700_000_000_000;
    const { state, nonce } = createInstagramOAuthState({
      accountId: "acct-123",
      userId: "user-123",
      now,
      secret: TEST_APP_SECRET,
    });

    expect(
      verifyInstagramOAuthState(`${state.slice(0, -4)}xxxx`, {
        expectedNonce: nonce,
        now,
        secret: TEST_APP_SECRET,
      })
    ).toEqual({ valid: false, error: "invalid_state_signature" });

    expect(
      verifyInstagramOAuthState(state, {
        expectedNonce: nonce,
        now: now + 20 * 60 * 1000,
        secret: TEST_APP_SECRET,
      })
    ).toEqual({ valid: false, error: "expired_state" });

    expect(
      verifyInstagramOAuthState(state, {
        expectedNonce: "different-nonce-value",
        now,
        secret: TEST_APP_SECRET,
      })
    ).toEqual({ valid: false, error: "state_nonce_mismatch" });
  });

  it("builds the Meta Unified Login URL with config_id and exact redirect URI", () => {
    const urlStr = buildInstagramUnifiedLoginUrl({
      appId: TEST_APP_ID,
      configId: TEST_CONFIG_ID,
      redirectUri: TEST_REDIRECT_URI,
      state: "ig1.payload.sig",
    });

    const parsed = new URL(urlStr);
    expect(parsed.origin).toBe("https://www.facebook.com");
    expect(parsed.pathname).toBe("/v25.0/dialog/oauth");
    expect(parsed.searchParams.get("client_id")).toBe(TEST_APP_ID);
    expect(parsed.searchParams.get("config_id")).toBe(TEST_CONFIG_ID);
    expect(parsed.searchParams.get("redirect_uri")).toBe(TEST_REDIRECT_URI);
    expect(parsed.searchParams.get("response_type")).toBe("code");
    expect(parsed.searchParams.get("override_default_response_type")).toBe("true");
    expect(parsed.searchParams.get("scope")).toBeNull();
  });
});

describe("Instagram Unified Login — SUAT Validation & Strict Account Discovery", () => {
  let fetchSpy;

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, "fetch");
  });

  afterEach(() => {
    fetchSpy.mockRestore();
  });

  it("preserves valid Never-expiring SYSTEM_USER tokens and explicitly rejects unexpected token types", () => {
    // Valid Never-expiring SUAT
    const ok = validateSystemUserAccessToken({
      ok: true,
      data: {
        isValid: true,
        type: "SYSTEM_USER",
        expiresAt: 0,
        isNonExpiring: true,
        scopes: ["instagram_basic", "instagram_manage_messages"],
      },
    });
    expect(ok.ok).toBe(true);
    expect(ok.tokenType).toBe("SYSTEM_USER");
    expect(ok.isNonExpiring).toBe(true);

    // Unexpected USER token (must be rejected explicitly, NOT silently exchanged)
    const userTok = validateSystemUserAccessToken({
      ok: true,
      data: {
        isValid: true,
        type: "USER",
        expiresAt: 1799999999,
        isNonExpiring: false,
        scopes: ["instagram_basic", "instagram_manage_messages"],
      },
    });
    expect(userTok.ok).toBe(false);
    expect(userTok.error).toBe("unexpected_token_type");

    // Expiring SYSTEM_USER token (must be flagged explicitly)
    const expiringSuat = validateSystemUserAccessToken({
      ok: true,
      data: {
        isValid: true,
        type: "SYSTEM_USER",
        expiresAt: 1799999999,
        isNonExpiring: false,
        scopes: ["instagram_basic", "instagram_manage_messages"],
      },
    });
    expect(expiringSuat.ok).toBe(false);
    expect(expiringSuat.error).toBe("unexpected_expiring_token");

    // Missing required permission
    const missingPerm = validateSystemUserAccessToken({
      ok: true,
      data: {
        isValid: true,
        type: "SYSTEM_USER",
        expiresAt: 0,
        isNonExpiring: true,
        scopes: ["instagram_basic"],
      },
    });
    expect(missingPerm.ok).toBe(false);
    expect(missingPerm.error).toBe("instagram_permissions_missing");
    expect(missingPerm.missingPermissions).toEqual(["instagram_manage_messages"]);
  });

  it("exchanges authorization code and handles exchange errors cleanly", async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "EAATEST_SUAT", token_type: "bearer" }),
    });
    const okRes = await exchangeInstagramCodeForToken({
      code: "code-1",
      appId: TEST_APP_ID,
      appSecret: TEST_APP_SECRET,
      redirectUri: TEST_REDIRECT_URI,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.accessToken).toBe("EAATEST_SUAT");

    fetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: "Code expired", code: 100 } }),
    });
    const errRes = await exchangeInstagramCodeForToken({
      code: "expired",
      appId: TEST_APP_ID,
      appSecret: TEST_APP_SECRET,
      redirectUri: TEST_REDIRECT_URI,
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.errorCode).toBe(100);
  });

  it("verifies /me/assigned_instagram_accounts against expected ID 17841433154794588 and diagnoses empty results without silent fallback", async () => {
    // 1. Exact match for 17841433154794588
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: TEST_IG_ID, username: TEST_IG_USERNAME, name: "Sellora Shop" }],
      }),
    });

    const matched = await discoverAssignedInstagramAccounts({
      accessToken: "IG_SUAT_TOKEN",
      expectedAccountId: TEST_IG_ID,
    });
    expect(matched.ok).toBe(true);
    expect(matched.selectedAccount.id).toBe(TEST_IG_ID);
    expect(matched.selectedAccount.username).toBe(TEST_IG_USERNAME);

    // 2. Empty result -> diagnoses token, business_management, granular_scopes, client_business_id
    //    NEVER falls back to /me/accounts!
    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ data: [] }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: "su-1", name: "Sellora SU" }), // no client_business_id
      });

    const emptyRes = await discoverAssignedInstagramAccounts({
      accessToken: "IG_SUAT_TOKEN",
      tokenInspection: {
        ok: true,
        data: {
          type: "SYSTEM_USER",
          scopes: ["instagram_basic", "instagram_manage_messages"],
          granularScopes: [],
        },
      },
    });
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.error).toBe("no_assigned_instagram_accounts");
    expect(emptyRes.diagnostics.hasBusinessManagement).toBe(false);
    expect(emptyRes.diagnostics.clientBusinessId).toBeNull();
    expect(emptyRes.diagnostics.probableCauses.length).toBeGreaterThanOrEqual(2);
    // Confirm /me/accounts was NEVER called
    const calledUrls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(calledUrls.some((u) => u.includes("/me/accounts"))).toBe(false);
  });

  it("inspects Instagram webhook subscription read-only via GET /{igAccountId}/subscribed_apps without unsupported POST", async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: TEST_APP_ID, name: "Sellora", subscribed_fields: INSTAGRAM_WEBHOOK_FIELDS }],
      }),
    });

    const sub = await checkInstagramWebhookSubscription({
      igAccountId: TEST_IG_ID,
      accessToken: "IG_SUAT_TOKEN",
      appId: TEST_APP_ID,
    });
    expect(sub.ok).toBe(true);
    expect(sub.subscribed).toBe(true);
    expect(fetchSpy.mock.calls[0][0]).toBe(`${META_GRAPH_BASE}/${TEST_IG_ID}/subscribed_apps`);
    expect(fetchSpy.mock.calls[0][1].method).toBe("GET");
  });

  it("writes canonical instagram_account_id and gracefully falls back if pre-migration", async () => {
    const updates = [];
    const mockDb = {
      from: () => ({
        update: (payload) => {
          updates.push(payload);
          return {
            eq: async () =>
              payload.instagram_account_id
                ? { error: { code: "42703", message: 'column "instagram_account_id" of relation "accounts" does not exist' } }
                : { error: null },
          };
        },
      }),
    };

    const res = await persistInstagramConnection(mockDb, "acct-1", {
      igAccountId: TEST_IG_ID,
      encryptedToken: "enc:v1:abc",
      handle: TEST_IG_USERNAME,
    });
    expect(res.error).toBeNull();
    expect(updates).toHaveLength(2);
    expect(updates[0].instagram_account_id).toBe(TEST_IG_ID);
    expect(updates[0].instagram_page_id).toBe(TEST_IG_ID);
    expect(updates[1]).not.toHaveProperty("instagram_account_id");
    expect(updates[1].instagram_page_id).toBe(TEST_IG_ID);
  });
});

describe("Route Handlers — Meta Connect, Meta Callback & Messenger Isolation", () => {
  let fetchSpy;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    supabaseTableHandlers = {};
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
    process.env.NEXT_PUBLIC_META_APP_ID = TEST_APP_ID;
    process.env.META_APP_ID = TEST_APP_ID;
    process.env.META_APP_SECRET = TEST_APP_SECRET;
    process.env.META_INSTAGRAM_CONFIG_ID = TEST_CONFIG_ID;
    process.env.META_INSTAGRAM_REDIRECT_URI = TEST_REDIRECT_URI;
    process.env.META_WEBHOOK_VERIFY_TOKEN = "verify-secret-token";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    process.env = { ...savedEnv };
  });

  it("initiates Instagram Unified Login with config_id and signed state cookie", async () => {
    mockAuthGetUser.mockResolvedValueOnce({ data: { user: { id: "owner-1" } }, error: null });

    const req = new Request("https://www.sellorachat.com/api/auth/meta-connect?platform=instagram");
    const res = await metaConnectGET(req);

    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location"));
    expect(location.searchParams.get("client_id")).toBe(TEST_APP_ID);
    expect(location.searchParams.get("config_id")).toBe(TEST_CONFIG_ID);
    expect(location.searchParams.get("redirect_uri")).toBe(TEST_REDIRECT_URI);
    expect(isInstagramUnifiedState(location.searchParams.get("state"))).toBe(true);
    expect(res.headers.get("set-cookie")).toContain(INSTAGRAM_STATE_COOKIE);
  });

  it("preserves Facebook Messenger OAuth flow completely unchanged (regression protection)", async () => {
    mockAuthGetUser.mockResolvedValueOnce({ data: { user: { id: "owner-1" } }, error: null });

    const req = new Request("https://www.sellorachat.com/api/auth/meta-connect?platform=facebook");
    const res = await metaConnectGET(req);

    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location"));
    expect(location.searchParams.get("config_id")).toBeNull();
    expect(location.searchParams.get("scope")).toContain("pages_messaging");
    expect(location.searchParams.get("state")).toBe("facebook_owner-1");
  });

  it("completes Instagram SUAT callback without fb_exchange_token and without touching Facebook Messenger fields", async () => {
    const { state, nonce } = createInstagramOAuthState({
      accountId: "owner-1",
      userId: "owner-1",
      secret: TEST_APP_SECRET,
    });
    mockAuthGetUser.mockResolvedValueOnce({ data: { user: { id: "owner-1" } }, error: null });
    mockCookieGet.mockReturnValue({ value: nonce });

    const accountUpdates = [];
    supabaseTableHandlers.accounts = (q) => {
      if (q.op === "select") return { data: [], error: null };
      if (q.op === "update") {
        accountUpdates.push(q.payload);
        return { data: null, error: null };
      }
      return { data: [], error: null };
    };

    // 1. oauth/access_token -> SUAT
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "IG_SUAT_123", token_type: "bearer" }),
    });
    // 2. debug_token -> SYSTEM_USER, expires_at: 0
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: {
          app_id: TEST_APP_ID,
          type: "SYSTEM_USER",
          is_valid: true,
          expires_at: 0,
          scopes: ["instagram_basic", "instagram_manage_messages"],
        },
      }),
    });
    // 3. /me/assigned_instagram_accounts
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: TEST_IG_ID, username: TEST_IG_USERNAME, name: "Sellora Shop" }],
      }),
    });
    // 4. GET /{igId}/subscribed_apps (read-only check; never POST)
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        data: [{ id: TEST_APP_ID, name: "Sellora", subscribed_fields: INSTAGRAM_WEBHOOK_FIELDS }],
      }),
    });

    const req = new Request(
      `https://www.sellorachat.com/api/auth/meta-callback?code=valid-code&state=${encodeURIComponent(state)}`,
      { headers: { "x-forwarded-host": "www.sellorachat.com", "x-forwarded-proto": "https" } }
    );
    const res = await metaCallbackGET(req);

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(
      "https://www.sellorachat.com/dashboard/settings?tab=channels&connected=instagram"
    );

    // Must NEVER have called fb_exchange_token or POST /{igId}/subscribed_apps
    const urls = fetchSpy.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes("fb_exchange_token"))).toBe(false);
    const subCall = fetchSpy.mock.calls.find((c) => String(c[0]).includes("/subscribed_apps"));
    expect(subCall?.[1]?.method).toBe("GET");

    // Canonical instagram_account_id written + mirrored to instagram_page_id
    expect(accountUpdates).toHaveLength(1);
    expect(accountUpdates[0].instagram_account_id).toBe(TEST_IG_ID);
    expect(accountUpdates[0].instagram_page_id).toBe(TEST_IG_ID);
    expect(accountUpdates[0].instagram_connected).toBe(true);
    expect(accountUpdates[0].instagram_handle).toBe(`@${TEST_IG_USERNAME}`);
    // STRICT ISOLATION: Facebook Messenger fields must NEVER be touched
    expect(accountUpdates[0]).not.toHaveProperty("facebook_page_id");
    expect(accountUpdates[0]).not.toHaveProperty("facebook_access_token");
    expect(accountUpdates[0]).not.toHaveProperty("facebook_connected");
  });

  it("explicitly rejects unexpected non-SUAT token types during callback", async () => {
    const { state, nonce } = createInstagramOAuthState({
      accountId: "owner-1",
      userId: "owner-1",
      secret: TEST_APP_SECRET,
    });
    mockAuthGetUser.mockResolvedValueOnce({ data: { user: { id: "owner-1" } }, error: null });
    mockCookieGet.mockReturnValue({ value: nonce });

    fetchSpy
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "USER_TOKEN_WRONG" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          data: {
            app_id: TEST_APP_ID,
            type: "USER",
            is_valid: true,
            expires_at: 1799999999,
            scopes: ["instagram_basic", "instagram_manage_messages"],
          },
        }),
      });

    const req = new Request(
      `https://www.sellorachat.com/api/auth/meta-callback?code=user-code&state=${encodeURIComponent(state)}`,
      { headers: { "x-forwarded-host": "www.sellorachat.com", "x-forwarded-proto": "https" } }
    );
    const res = await metaCallbackGET(req);
    expect(res.headers.get("location")).toContain("error=unexpected_token_type");
  });
});

describe("Instagram Webhooks & Messaging — Verification, Events, Deduplication & Isolation", () => {
  let fetchSpy;
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    supabaseTableHandlers = {};
    fetchSpy = vi.spyOn(globalThis, "fetch");
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-key";
    process.env.META_APP_SECRET = TEST_APP_SECRET;
    process.env.META_WEBHOOK_VERIFY_TOKEN = "verify-secret-token";
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    process.env = { ...savedEnv };
  });

  function signPayload(rawBody) {
    return "sha256=" + crypto.createHmac("sha256", TEST_APP_SECRET).update(rawBody).digest("hex");
  }

  it("verifies Instagram webhook GET challenge and rejects invalid tokens", async () => {
    const okReq = new Request(
      "https://www.sellorachat.com/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=verify-secret-token&hub.challenge=CHALLENGE_123"
    );
    const okRes = await igWebhookGET(okReq);
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("CHALLENGE_123");

    const badReq = new Request(
      "https://www.sellorachat.com/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=CHALLENGE_123"
    );
    const badRes = await igWebhookGET(badReq);
    expect(badRes.status).toBe(403);
  });

  it("parses Instagram messages, postbacks, and read receipts while skipping echoes and preserving Messenger parser", () => {
    const igPayload = {
      object: "instagram",
      entry: [
        {
          id: TEST_IG_ID,
          messaging: [
            { sender: { id: "ig-user-1" }, recipient: { id: TEST_IG_ID }, timestamp: 1001, message: { mid: "m1", text: "Hi", is_echo: true } },
            { sender: { id: "ig-user-1" }, recipient: { id: TEST_IG_ID }, timestamp: 1002, message: { mid: "m2", text: "Price please" } },
            { sender: { id: "ig-user-1" }, recipient: { id: TEST_IG_ID }, timestamp: 1003, postback: { mid: "p1", title: "Order Now", payload: "ORDER_1" } },
            { sender: { id: "ig-user-1" }, recipient: { id: TEST_IG_ID }, timestamp: 1004, read: { watermark: 1002 } },
          ],
        },
      ],
    };

    const events = parseInstagramWebhook(igPayload);
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({ type: "message", pageId: TEST_IG_ID, messageId: "m2", text: "Price please" });
    expect(events[1]).toMatchObject({ type: "postback", pageId: TEST_IG_ID, title: "Order Now", payload: "ORDER_1" });
    expect(events[2]).toMatchObject({ type: "read", pageId: TEST_IG_ID, watermark: 1002 });

    // Messenger regression check
    const fbEvents = parseFacebookWebhook({
      object: "page",
      entry: [
        {
          id: "fb-page-999",
          messaging: [
            { sender: { id: "psid-1" }, recipient: { id: "fb-page-999" }, timestamp: 2000, message: { mid: "fbm1", text: "Hello FB" } },
          ],
        },
      ],
    });
    expect(fbEvents).toHaveLength(1);
    expect(fbEvents[0]).toMatchObject({ type: "message", pageId: "fb-page-999", messageId: "fbm1", text: "Hello FB" });
  });

  it("routes incoming Instagram webhook by instagram_account_id and deduplicates duplicate events", async () => {
    supabaseTableHandlers.accounts = (q) => {
      const igFilter = q.filters.find((f) => f[1] === "instagram_account_id");
      if (igFilter && igFilter[2] === TEST_IG_ID) {
        return {
          data: [{ id: "tenant-A", instagram_account_id: TEST_IG_ID, instagram_access_token: "IG_SUAT_TOKEN" }],
          error: null,
        };
      }
      return { data: [], error: null };
    };

    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ name: "Mona", username: "mona_eg", profile_pic: "https://img/1.jpg" }),
    });

    const payload = JSON.stringify({
      object: "instagram",
      entry: [
        {
          id: TEST_IG_ID,
          messaging: [
            {
              sender: { id: "igsid-555" },
              recipient: { id: TEST_IG_ID },
              timestamp: 1710000000,
              message: { mid: "mid.dup.001", text: "Is size M available?" },
            },
          ],
        },
      ],
    });

    mockHeadersGet.mockReturnValue(signPayload(payload));

    mockClaimWebhookEvent.mockResolvedValueOnce({ claimed: true, eventId: "evt-1", attempts: 1, maxAttempts: 5 });
    mockProcessIncomingMessage.mockResolvedValueOnce(undefined);

    const res1 = await igWebhookPOST(new Request("https://www.sellorachat.com/api/webhooks/instagram", { method: "POST", body: payload }));
    expect(res1.status).toBe(200);
    expect(mockProcessIncomingMessage).toHaveBeenCalledTimes(1);
    expect(mockProcessIncomingMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: "instagram",
        accountId: "tenant-A",
        pageId: TEST_IG_ID,
        senderId: "igsid-555",
        senderName: "Mona",
        platformMessageId: "mid.dup.001",
      })
    );

    // Duplicate delivery -> skipped
    mockClaimWebhookEvent.mockResolvedValueOnce({ claimed: false, duplicate: true });
    const res2 = await igWebhookPOST(new Request("https://www.sellorachat.com/api/webhooks/instagram", { method: "POST", body: payload }));
    expect(res2.status).toBe(200);
    expect(mockProcessIncomingMessage).toHaveBeenCalledTimes(1);
  });

  it("sends outgoing Instagram replies to /{igAccountId}/messages and surfaces code 190 expiration clearly", async () => {
    fetchSpy.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ recipient_id: "igsid-555", message_id: "m_reply_1" }),
    });

    const sent = await sendMessage({
      recipientId: "igsid-555",
      message: "Yes! Size M is in stock.",
      pageId: TEST_IG_ID,
      accessToken: "IG_SUAT_TOKEN",
    });

    expect(sent.message_id).toBe("m_reply_1");
    expect(fetchSpy.mock.calls[0][0]).toBe(`${META_GRAPH_BASE}/${TEST_IG_ID}/messages`);
    expect(fetchSpy.mock.calls[0][1].headers.Authorization).toBe("Bearer IG_SUAT_TOKEN");

    fetchSpy.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ error: { code: 190, message: "Session has expired" } }),
    });
    await expect(
      sendMessage({
        recipientId: "igsid-555",
        message: "Test",
        pageId: TEST_IG_ID,
        accessToken: "EXPIRED_TOKEN",
      })
    ).rejects.toThrow(/expired or revoked/i);
  });
});
