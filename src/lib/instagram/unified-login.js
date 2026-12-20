/**
 * Meta Instagram API with Unified Login (Facebook Login for Business — SUAT)
 *
 * Architecture:
 *  - Meta Login Configuration (`config_id`) is configured to issue a
 *    Business Integration System User Access Token (SUAT) with Never expiration.
 *  - Preserves valid `SYSTEM_USER` non-expiring tokens as-is (NEVER calls
 *    `fb_exchange_token` 60-day exchange or unnecessary refresh lifecycles).
 *  - Handles unexpected token types (e.g. `USER`, `PAGE`, or expiring tokens)
 *    explicitly by rejecting with structured diagnostics.
 *  - Discovers authorized Instagram Professional Accounts strictly via
 *    `GET /me/assigned_instagram_accounts` — never silently falls back to an
 *    unrelated Facebook Page or claims success on an empty result.
 *  - Completely isolated from Facebook Messenger OAuth, tokens, and webhooks.
 */

import crypto from "crypto";

export const META_GRAPH_VERSION = "v25.0";
export const META_GRAPH_BASE = `https://graph.facebook.com/${META_GRAPH_VERSION}`;
export const META_DIALOG_BASE = `https://www.facebook.com/${META_GRAPH_VERSION}/dialog/oauth`;

export const INSTAGRAM_STATE_PREFIX = "ig1";
export const INSTAGRAM_STATE_TTL_MS = 15 * 60 * 1000; // 15 minutes
export const INSTAGRAM_STATE_COOKIE = "sellora_ig_oauth_state";

export const INSTAGRAM_REQUIRED_PERMISSIONS = [
  "instagram_basic",
  "instagram_manage_messages",
];

export const INSTAGRAM_COMMENT_PERMISSION = "instagram_manage_comments";

/**
 * Verify whether a replacement token is safe to overwrite an existing working token.
 * Rejects any token that is invalid, missing baseline messaging permissions, or missing
 * required comment permissions (never silently downgrades a working token).
 */
export function validateSafeTokenReplacement({
  inspection,
  requiredBaseScopes = [],
  requiredAddedScopes = [],
  expectedAppId = null,
} = {}) {
  if (!inspection?.ok || !inspection?.data?.isValid) {
    return {
      safe: false,
      error: "invalid_replacement_token",
      message: "Replacement token could not be verified via /debug_token; existing token preserved.",
    };
  }
  if (expectedAppId && inspection.data.appId && String(inspection.data.appId) !== String(expectedAppId)) {
    return {
      safe: false,
      error: "app_id_mismatch",
      message: "Replacement token belongs to a different Meta App; existing token preserved.",
    };
  }
  const granted = Array.isArray(inspection.data.scopes) ? inspection.data.scopes : [];
  if (granted.length === 0) {
    return {
      safe: false,
      error: "unverifiable_scopes",
      message: "Could not verify granted scopes on replacement token; existing token preserved.",
    };
  }
  const requiredAll = [...new Set([...requiredBaseScopes, ...requiredAddedScopes])];
  const missing = requiredAll.filter((s) => !granted.includes(s));
  if (missing.length > 0) {
    return {
      safe: false,
      error: "insufficient_replacement_scopes",
      missingScopes: missing,
      grantedScopes: granted,
      message: `Replacement token is missing required permissions (${missing.join(", ")}); existing working token was preserved untouched.`,
    };
  }
  return { safe: true, grantedScopes: granted };
}

export const INSTAGRAM_WEBHOOK_FIELDS = [
  "messages",
  "messaging_postbacks",
  "messaging_seen",
];

const DEFAULT_REDIRECT_URI = "https://www.sellorachat.com/api/auth/meta-callback";

/**
 * Resolve Meta App credentials & Instagram Unified Login configuration from env.
 * Never returns or logs secrets in client-visible payloads.
 */
export function getInstagramUnifiedConfig() {
  const appId = process.env.META_APP_ID || process.env.NEXT_PUBLIC_META_APP_ID || "";
  const appSecret = process.env.META_APP_SECRET || "";
  const configId =
    process.env.META_INSTAGRAM_CONFIG_ID ||
    process.env.NEXT_PUBLIC_META_INSTAGRAM_CONFIG_ID ||
    "";

  const appUrl = (process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/+$/, "");
  const redirectUri =
    process.env.META_INSTAGRAM_REDIRECT_URI ||
    (appUrl ? `${appUrl}/api/auth/meta-callback` : DEFAULT_REDIRECT_URI);

  return {
    appId,
    appSecret,
    configId,
    redirectUri,
  };
}

function getStateSigningSecret(explicitSecret) {
  const secret =
    explicitSecret ||
    process.env.META_OAUTH_STATE_SECRET ||
    process.env.META_APP_SECRET ||
    process.env.TOKEN_ENCRYPTION_KEY;

  if (!secret) {
    throw new Error(
      "OAuth state signing secret is not configured (set META_APP_SECRET or META_OAUTH_STATE_SECRET)"
    );
  }
  return secret;
}

/**
 * Generate a signed, time-limited OAuth state token for Instagram Unified Login.
 * Format: `ig1.<base64url(json)>.<base64url(hmac-sha256)>`
 */
export function createInstagramOAuthState({ accountId, userId, now = Date.now(), secret } = {}) {
  if (!accountId || !userId) {
    throw new Error("accountId and userId are required to create OAuth state");
  }

  const nonce = crypto.randomBytes(16).toString("hex");
  const payload = {
    p: "instagram",
    a: String(accountId),
    u: String(userId),
    n: nonce,
    iat: now,
    exp: now + INSTAGRAM_STATE_TTL_MS,
  };

  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingKey = getStateSigningSecret(secret);
  const sig = crypto
    .createHmac("sha256", signingKey)
    .update(`${INSTAGRAM_STATE_PREFIX}.${encoded}`)
    .digest("base64url");

  return {
    state: `${INSTAGRAM_STATE_PREFIX}.${encoded}.${sig}`,
    nonce,
    expiresAt: payload.exp,
  };
}

/**
 * Validate a signed Instagram OAuth state token (timing-safe HMAC + TTL + optional cookie nonce).
 */
export function verifyInstagramOAuthState(state, { expectedNonce, now = Date.now(), secret } = {}) {
  if (!state || typeof state !== "string") {
    return { valid: false, error: "missing_state" };
  }

  const parts = state.split(".");
  if (parts.length !== 3 || parts[0] !== INSTAGRAM_STATE_PREFIX) {
    return { valid: false, error: "invalid_state_format" };
  }

  const [, encoded, providedSig] = parts;
  if (!encoded || !providedSig) {
    return { valid: false, error: "invalid_state_format" };
  }

  let signingKey;
  try {
    signingKey = getStateSigningSecret(secret);
  } catch {
    return { valid: false, error: "server_config" };
  }

  const expectedSig = crypto
    .createHmac("sha256", signingKey)
    .update(`${INSTAGRAM_STATE_PREFIX}.${encoded}`)
    .digest("base64url");

  const sigBuf = Buffer.from(providedSig, "utf8");
  const expBuf = Buffer.from(expectedSig, "utf8");
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false, error: "invalid_state_signature" };
  }

  let payload;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { valid: false, error: "malformed_state_payload" };
  }

  if (payload.p !== "instagram" || !payload.a || !payload.u || !payload.n) {
    return { valid: false, error: "invalid_state_payload" };
  }

  if (typeof payload.exp !== "number" || now > payload.exp) {
    return { valid: false, error: "expired_state" };
  }

  if (expectedNonce) {
    const nonceBuf = Buffer.from(String(payload.n), "utf8");
    const expectedNonceBuf = Buffer.from(String(expectedNonce), "utf8");
    if (
      nonceBuf.length !== expectedNonceBuf.length ||
      !crypto.timingSafeEqual(nonceBuf, expectedNonceBuf)
    ) {
      return { valid: false, error: "state_nonce_mismatch" };
    }
  }

  return {
    valid: true,
    platform: "instagram",
    accountId: payload.a,
    userId: payload.u,
    nonce: payload.n,
    issuedAt: payload.iat,
    expiresAt: payload.exp,
  };
}

export function isInstagramUnifiedState(state) {
  return typeof state === "string" && state.startsWith(`${INSTAGRAM_STATE_PREFIX}.`);
}

/**
 * Build the Meta Instagram Unified Login authorization URL using `config_id`.
 */
export function buildInstagramUnifiedLoginUrl({ appId, configId, redirectUri, state }) {
  if (!appId) throw new Error("META_APP_ID is required");
  if (!configId) throw new Error("META_INSTAGRAM_CONFIG_ID is required");
  if (!redirectUri) throw new Error("redirectUri is required");
  if (!state) throw new Error("state is required");

  const params = new URLSearchParams({
    client_id: appId,
    config_id: configId,
    redirect_uri: redirectUri,
    response_type: "code",
    override_default_response_type: "true",
    state,
  });

  return `${META_DIALOG_BASE}?${params.toString()}`;
}

async function safeGraphFetch(url, options = {}) {
  const res = await fetch(url, options);
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { ok: res.ok, status: res.status, body };
}

/**
 * Step 1: Exchange OAuth authorization `code` for the Business Integration System User
 * Access Token (SUAT) via `graph.facebook.com/v25.0/oauth/access_token`.
 */
export async function exchangeInstagramCodeForToken({ code, appId, appSecret, redirectUri }) {
  if (!code || !appId || !appSecret || !redirectUri) {
    return {
      ok: false,
      error: "missing_token_exchange_params",
      errorMessage: "Missing required parameters for token exchange",
    };
  }

  const params = new URLSearchParams({
    client_id: appId,
    client_secret: appSecret,
    redirect_uri: redirectUri,
    code,
  });

  const { ok, status, body } = await safeGraphFetch(
    `${META_GRAPH_BASE}/oauth/access_token?${params.toString()}`,
    { method: "GET" }
  );

  if (!ok || body?.error || !body?.access_token) {
    return {
      ok: false,
      status,
      error: body?.error?.type || "token_exchange_failed",
      errorCode: body?.error?.code || null,
      errorMessage: body?.error?.message || "Failed to exchange authorization code for access token",
    };
  }

  return {
    ok: true,
    status,
    accessToken: body.access_token,
    tokenType: body.token_type || "bearer",
    expiresIn: typeof body.expires_in === "number" ? body.expires_in : null,
    granularScopes: Array.isArray(body.granular_scopes) ? body.granular_scopes : [],
  };
}

/**
 * Step 2: Inspect the returned token via `/debug_token`.
 */
export async function inspectMetaToken({ inputToken, appId, appSecret }) {
  if (!inputToken || !appId || !appSecret) {
    return { ok: false, error: "missing_debug_params" };
  }

  const params = new URLSearchParams({
    input_token: inputToken,
    access_token: `${appId}|${appSecret}`,
  });

  const { ok, status, body } = await safeGraphFetch(
    `${META_GRAPH_BASE}/debug_token?${params.toString()}`,
    { method: "GET" }
  );

  if (!ok || body?.error || !body?.data) {
    return {
      ok: false,
      status,
      error: body?.error?.message || "debug_token_failed",
    };
  }

  const d = body.data;
  const expiresAt = typeof d.expires_at === "number" ? d.expires_at : null;

  return {
    ok: true,
    status,
    data: {
      appId: d.app_id,
      type: d.type || "UNKNOWN",
      isValid: !!d.is_valid,
      expiresAt,
      dataAccessExpiresAt: d.data_access_expires_at ?? null,
      isNonExpiring: expiresAt === 0 || expiresAt === null,
      scopes: Array.isArray(d.scopes) ? d.scopes : [],
      granularScopes: Array.isArray(d.granular_scopes) ? d.granular_scopes : [],
      userId: d.user_id || null,
    },
  };
}

/**
 * Step 2b: Strictly validate that the exchanged token is a valid, non-expiring
 * Business Integration System User Access Token (SUAT).
 *
 * - Preserves valid `SYSTEM_USER` tokens as-is (NO `fb_exchange_token` exchange).
 * - Explicitly rejects invalid, unexpected (`USER` / `PAGE`), or expiring tokens
 *   with clear diagnostics so Meta configuration mismatches are never masked.
 */
export function validateSystemUserAccessToken(inspection) {
  if (!inspection?.ok || !inspection.data) {
    return {
      ok: false,
      error: "token_inspection_failed",
      message: inspection?.error || "Could not verify returned Meta access token via debug_token",
    };
  }

  const { isValid, type, expiresAt, isNonExpiring, scopes } = inspection.data;

  if (!isValid) {
    return {
      ok: false,
      error: "invalid_token",
      tokenType: type,
      expiresAt,
      message: "Meta returned an invalid or revoked access token",
    };
  }

  if (type !== "SYSTEM_USER") {
    return {
      ok: false,
      error: "unexpected_token_type",
      tokenType: type,
      expiresAt,
      message: `Expected SYSTEM_USER (SUAT) token from Unified Login config, but received type "${type}". Verify the Meta Login Configuration is set to System-user access token.`,
    };
  }

  if (!isNonExpiring && typeof expiresAt === "number" && expiresAt > 0) {
    return {
      ok: false,
      error: "unexpected_expiring_token",
      tokenType: type,
      expiresAt,
      message: `Expected Never-expiring SYSTEM_USER token, but received expires_at=${expiresAt}. Verify token expiration is set to Never in the Meta Login Configuration.`,
    };
  }

  const missingRequired = INSTAGRAM_REQUIRED_PERMISSIONS.filter(
    (perm) => !scopes.includes(perm)
  );
  if (missingRequired.length > 0) {
    return {
      ok: false,
      error: "instagram_permissions_missing",
      tokenType: type,
      expiresAt,
      missingPermissions: missingRequired,
      grantedScopes: scopes,
      message: `Missing required Instagram permissions: ${missingRequired.join(", ")}`,
    };
  }

  return {
    ok: true,
    tokenType: type,
    isNonExpiring: true,
    expiresAt: 0,
    grantedScopes: scopes,
  };
}

/**
 * Step 3: Discover the authorized Instagram Professional Account(s) strictly via
 * `GET /me/assigned_instagram_accounts`.
 *
 * - NEVER silently falls back to an unrelated Facebook Page or account.
 * - If `/me/assigned_instagram_accounts` returns empty or errors, collects
 *   actionable diagnostics (token type, granted scopes, `business_management`
 *   presence, `granular_scopes` target_ids, and `/me?fields=id,client_business_id`).
 * - If `expectedAccountId` is provided, verifies that exact ID is present.
 */
export async function discoverAssignedInstagramAccounts({
  accessToken,
  tokenInspection = null,
  expectedAccountId = null,
}) {
  const res = await safeGraphFetch(
    `${META_GRAPH_BASE}/me/assigned_instagram_accounts?fields=id,username,name,profile_picture_url`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  const rawAccounts =
    res.ok && Array.isArray(res.body?.data)
      ? res.body.data
          .filter((a) => a && a.id)
          .map((a) => ({
            id: String(a.id),
            username: a.username || null,
            name: a.name || a.username || null,
            profilePictureUrl: a.profile_picture_url || null,
          }))
      : [];

  if (rawAccounts.length > 0) {
    if (expectedAccountId) {
      const matched = rawAccounts.find((a) => a.id === String(expectedAccountId));
      if (!matched) {
        return {
          ok: false,
          error: "expected_instagram_account_not_assigned",
          accounts: rawAccounts,
          diagnostics: {
            expectedAccountId: String(expectedAccountId),
            returnedAccountIds: rawAccounts.map((a) => a.id),
            message: `Expected Instagram account ${expectedAccountId} was not in /me/assigned_instagram_accounts.`,
          },
        };
      }
      return {
        ok: true,
        accounts: [matched],
        selectedAccount: matched,
        endpoint: "/me/assigned_instagram_accounts",
      };
    }

    return {
      ok: true,
      accounts: rawAccounts,
      selectedAccount: rawAccounts[0],
      endpoint: "/me/assigned_instagram_accounts",
    };
  }

  // Empty or failed discovery — diagnose thoroughly instead of silently falling back
  const meRes = await safeGraphFetch(
    `${META_GRAPH_BASE}/me?fields=id,name,client_business_id`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  const grantedScopes = tokenInspection?.data?.scopes || [];
  const granularScopes = tokenInspection?.data?.granularScopes || [];
  const granularTargetIds = [];
  for (const gs of granularScopes) {
    if (Array.isArray(gs?.target_ids)) {
      for (const tid of gs.target_ids) {
        if (tid && !granularTargetIds.includes(String(tid))) {
          granularTargetIds.push(String(tid));
        }
      }
    }
  }

  const hasBusinessManagement = grantedScopes.includes("business_management");
  const missingPermissions = INSTAGRAM_REQUIRED_PERMISSIONS.filter(
    (p) => !grantedScopes.includes(p)
  );

  const probableCauses = [];
  if (!res.ok && res.body?.error) {
    probableCauses.push(`Graph API error (${res.body.error.code || res.status}): ${res.body.error.message}`);
  }
  if (missingPermissions.length > 0) {
    probableCauses.push(`Missing required permissions: ${missingPermissions.join(", ")}`);
  }
  if (granularTargetIds.length === 0) {
    probableCauses.push(
      "No Instagram business assets were selected during the Unified Login asset-selection dialog."
    );
  }
  if (!hasBusinessManagement) {
    probableCauses.push(
      "Token does not include `business_management`. Some Meta Business Portfolio asset queries require the Instagram account to be explicitly assigned to the Business Portfolio or `business_management` enabled in the Login Configuration."
    );
  }
  if (!meRes.body?.client_business_id) {
    probableCauses.push(
      "System User `/me` response has no `client_business_id` — verify the Meta Login Configuration is bound to a Business Portfolio with the Instagram Professional account assigned."
    );
  }

  return {
    ok: false,
    error: "no_assigned_instagram_accounts",
    accounts: [],
    selectedAccount: null,
    diagnostics: {
      endpoint: "/me/assigned_instagram_accounts",
      apiStatus: res.status,
      apiError: res.body?.error
        ? { code: res.body.error.code, type: res.body.error.type, message: res.body.error.message }
        : null,
      tokenType: tokenInspection?.data?.type || "UNKNOWN",
      grantedScopes,
      missingPermissions,
      hasBusinessManagement,
      granularTargetIds,
      clientBusinessId: meRes.body?.client_business_id || null,
      systemUserId: meRes.body?.id || null,
      probableCauses,
    },
  };
}

/**
 * Step 4 (Read-Only): Inspect whether our Meta App is subscribed to webhooks
 * for this Instagram Professional Account via `GET /{igAccountId}/subscribed_apps`.
 *
 * IMPORTANT (Meta Graph API):
 *  - `/{ig-user-id}/subscribed_apps` on `graph.facebook.com` is READ-ONLY.
 *  - App-level webhook fields (`messages`, `messaging_postbacks`, `messaging_seen`)
 *    are configured in the Meta App Dashboard.
 *  - Account-level webhook delivery is enabled via the Meta App Dashboard's
 *    Webhook Subscription toggle for the Instagram account (we NEVER send an
 *    unsupported `POST` or disable existing subscriptions).
 */
export async function checkInstagramWebhookSubscription({ igAccountId, accessToken, appId }) {
  if (!igAccountId || !accessToken) {
    return { ok: false, subscribed: false, error: "missing_subscription_params" };
  }

  const res = await safeGraphFetch(
    `${META_GRAPH_BASE}/${encodeURIComponent(igAccountId)}/subscribed_apps`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
    }
  );

  if (!res.ok || res.body?.error) {
    return {
      ok: false,
      status: res.status,
      subscribed: false,
      apps: [],
      error: res.body?.error?.message || "webhook_subscription_check_failed",
      errorCode: res.body?.error?.code || null,
    };
  }

  const apps = Array.isArray(res.body?.data) ? res.body.data : [];
  const isAppSubscribed = appId
    ? apps.some((a) => String(a?.id) === String(appId))
    : apps.length > 0;

  return {
    ok: true,
    status: res.status,
    subscribed: isAppSubscribed,
    apps: apps.map((a) => ({
      id: a?.id ? String(a.id) : null,
      name: a?.name || null,
      subscribedFields: Array.isArray(a?.subscribed_fields) ? a.subscribed_fields : [],
    })),
  };
}

/**
 * Backward-compatible helper: checks if a PostgREST/Postgres error indicates
 * `instagram_account_id` has not been migrated yet in this environment.
 */
function isMissingInstagramAccountIdColumnError(error) {
  if (!error) return false;
  const msg = String(error.message || error.details || "");
  return (
    (error.code === "42703" || error.code === "PGRST204" || msg.includes("instagram_account_id")) &&
    msg.includes("instagram_account_id")
  );
}

/**
 * Persist an Instagram connection using `instagram_account_id` (canonical) and
 * mirroring `instagram_page_id` (legacy compatibility). Never touches `facebook_*`.
 */
export async function persistInstagramConnection(
  supabase,
  accountId,
  { igAccountId, encryptedToken, handle = null }
) {
  const fullPayload = {
    instagram_account_id: String(igAccountId),
    instagram_page_id: String(igAccountId),
    instagram_access_token: encryptedToken,
    instagram_connected: true,
  };
  if (handle) {
    fullPayload.instagram_handle = `@${String(handle).replace(/^@/, "")}`;
  }

  const res = await supabase.from("accounts").update(fullPayload).eq("id", accountId);
  if (res.error && isMissingInstagramAccountIdColumnError(res.error)) {
    const { instagram_account_id: _omitted, ...legacyPayload } = fullPayload;
    return supabase.from("accounts").update(legacyPayload).eq("id", accountId);
  }
  return res;
}

/**
 * Clear an Instagram connection on an account (canonical + legacy columns).
 * Never touches `facebook_*` columns.
 */
export async function clearInstagramConnection(supabase, accountId) {
  const fullClear = {
    instagram_account_id: null,
    instagram_page_id: null,
    instagram_access_token: null,
    instagram_connected: false,
  };

  const res = await supabase.from("accounts").update(fullClear).eq("id", accountId);
  if (res.error && isMissingInstagramAccountIdColumnError(res.error)) {
    const { instagram_account_id: _omitted, ...legacyClear } = fullClear;
    return supabase.from("accounts").update(legacyClear).eq("id", accountId);
  }
  return res;
}

/**
 * Look up Sellora account(s) by Instagram Professional Account ID.
 * Checks `instagram_account_id` first, then `instagram_page_id` (backward-compatible).
 */
export async function findAccountsByInstagramId(supabase, igAccountId, { excludeAccountId = null } = {}) {
  const targetId = String(igAccountId);

  let q1 = supabase
    .from("accounts")
    .select("id, instagram_account_id, instagram_page_id, instagram_access_token, facebook_access_token")
    .eq("instagram_account_id", targetId);
  if (excludeAccountId) q1 = q1.neq("id", excludeAccountId);

  const res1 = await q1;
  if (!res1.error && Array.isArray(res1.data) && res1.data.length > 0) {
    return res1.data;
  }

  // Fallback to legacy `instagram_page_id` (also handles pre-migration environments)
  let q2 = supabase
    .from("accounts")
    .select("id, instagram_page_id, instagram_access_token, facebook_access_token")
    .eq("instagram_page_id", targetId);
  if (excludeAccountId) q2 = q2.neq("id", excludeAccountId);

  const res2 = await q2;
  if (!res2.error && Array.isArray(res2.data) && res2.data.length > 0) {
    return res2.data;
  }

  return [];
}
