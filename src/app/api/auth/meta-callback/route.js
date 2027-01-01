import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { encryptToken } from "@/lib/token-encryption";
import {
  INSTAGRAM_STATE_COOKIE,
  getInstagramUnifiedConfig,
  isInstagramUnifiedState,
  verifyInstagramOAuthState,
  exchangeInstagramCodeForToken,
  inspectMetaToken,
  validateSystemUserAccessToken,
  validateSafeTokenReplacement,
  discoverAssignedInstagramAccounts,
  checkInstagramWebhookSubscription,
  persistInstagramConnection,
  clearInstagramConnection,
  findAccountsByInstagramId,
} from "@/lib/instagram/unified-login";

const META_API_URL = "https://graph.facebook.com/v25.0";

// Lazy Supabase admin client (server-side only)
let _supabase = null;
function getSupabase() {
  if (!_supabase) {
    _supabase = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _supabase;
}

/**
 * Safe JSON fetch helper — captures both the parsed body AND the HTTP status,
 * so we can log everything to the diagnostics table even when the response
 * is an error.
 */
async function graphGet(url) {
  const res = await fetch(url, { method: "GET" });
  let body = null;
  try { body = await res.json(); } catch { try { body = await res.text(); } catch {} }
  return { status: res.status, body };
}

/**
 * GET /api/auth/meta-callback
 *
 * Meta OAuth callback handler for Instagram & Facebook connections.
 *
 * This version captures FULL raw Graph API responses at every step and
 * saves them to the `meta_oauth_debug` table so the user can inspect
 * exactly what Facebook returned — critical for debugging the
 * "No Facebook Pages found" error.
 */
export async function GET(request) {
  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const error = url.searchParams.get("error");
  const errorReason = url.searchParams.get("error_reason");
  const errorMessage = url.searchParams.get("error_message");

  console.log("[META-CALLBACK] OAuth callback received");

  // Determine the public base URL safely (prevent Host / X-Forwarded-Host open-redirect injection)
  const allowedHosts = new Set(["sellorachat.com", "www.sellorachat.com", "localhost", "127.0.0.1"]);
  if (process.env.NEXT_PUBLIC_APP_URL) {
    try { allowedHosts.add(new URL(process.env.NEXT_PUBLIC_APP_URL).hostname); } catch {}
  }
  if (process.env.VERCEL_URL) {
    allowedHosts.add(process.env.VERCEL_URL.replace(/^https?:\/\//, "").split("/")[0].split(":")[0]);
  }
  const rawForwardedHost = (request.headers.get("x-forwarded-host") || "").split(",")[0].trim();
  const forwardedHostname = rawForwardedHost.split(":")[0].toLowerCase();
  const forwardedProto = request.headers.get("x-forwarded-proto") === "http" ? "http" : "https";
  const trustedAppOrigin = process.env.NEXT_PUBLIC_APP_URL
    ? process.env.NEXT_PUBLIC_APP_URL.replace(/\/$/, "")
    : url.origin;
  const isAllowedForwardedHost =
    rawForwardedHost &&
    /^[a-z0-9.-]+(:\d+)?$/i.test(rawForwardedHost) &&
    (allowedHosts.has(forwardedHostname) || forwardedHostname.endsWith(".sellorachat.com"));
  const baseUrl = isAllowedForwardedHost
    ? `${forwardedProto}://${rawForwardedHost}`
    : trustedAppOrigin;

  console.log("[META-CALLBACK] Base URL:", baseUrl);

  const redirectUrl = (path) => `${baseUrl}${path}`;

  // ─── Handle user denial or Meta errors ───
  if (error) {
    console.warn(`[META-CALLBACK] OAuth error: ${error} - ${errorMessage}`);
    if (error === "access_denied" || errorReason === "user_denied") {
      return NextResponse.redirect(
        redirectUrl("/dashboard/settings?tab=channels&error=user_denied")
      );
    }
    return NextResponse.redirect(
      redirectUrl(`/dashboard/settings?tab=channels&error=${encodeURIComponent(errorReason || error)}`)
    );
  }

  // ─── Validate required params ───
  if (!code || !state) {
    console.error("[META-CALLBACK] Missing code or state!");
    return NextResponse.redirect(
      redirectUrl("/dashboard/settings?tab=channels&error=missing_params")
    );
  }

  // SECURITY: Verify the user is authenticated before processing the OAuth callback
  const { createServerClient: createServerClientSSR } = await import("@supabase/ssr");
  const { cookies: getCookies } = await import("next/headers");

  let authenticatedUserId = null;
  let igStateCookieNonce = null;
  try {
    const cookieStore = await getCookies();
    igStateCookieNonce = cookieStore.get(INSTAGRAM_STATE_COOKIE)?.value || null;
    const supabaseAuth = createServerClientSSR(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      { cookies: { getAll() { return cookieStore.getAll(); } } }
    );
    const { data: { user }, error: authErr } = await supabaseAuth.auth.getUser();
    if (!authErr && user) {
      authenticatedUserId = user.id;
    }
  } catch (e) {
    console.warn("[META-CALLBACK] Could not verify user session:", e.message);
  }

  // ─── Instagram Unified Login Callback (Isolated from Messenger) ───
  if (isInstagramUnifiedState(state)) {
    return handleInstagramUnifiedCallback({
      code,
      state,
      authenticatedUserId,
      igStateCookieNonce,
      redirectUrl,
    });
  }

  // Parse the legacy state for Messenger: "facebook_{accountId}" or opt-in "facebookcomments_{accountId}"
  const [rawPlatform, ...accountIdParts] = state.split("_");
  const isFacebookCommentsReconnect = rawPlatform === "facebookcomments";
  const platform = isFacebookCommentsReconnect ? "facebook" : rawPlatform;
  const accountId = accountIdParts.join("_");

  // SECURITY: Require authenticated session. Do NOT skip the check when
  // authenticatedUserId is null — that allows an attacker to complete OAuth
  // while unauthenticated and have their FB token saved to a victim's account.
  if (!authenticatedUserId) {
    console.error("[META-CALLBACK] No authenticated user session — rejecting.");
    return NextResponse.redirect(
      redirectUrl("/dashboard/settings?tab=channels&error=auth_required")
    );
  }

  // SECURITY: Verify the authenticated user is allowed to manage this account.
  if (authenticatedUserId === accountId) {
    console.log("[META-CALLBACK] ✅ User is the owner");
  } else {
    const supabase = getSupabase();
    const { data: membership } = await supabase
      .from("team_members")
      .select("id, role, invite_status, status")
      .eq("user_id", authenticatedUserId)
      .eq("account_id", accountId)
      .maybeSingle();

    const isAcceptedMember = membership &&
      membership.invite_status === "accepted" &&
      (membership.status === "active" || membership.status === null || membership.status === undefined);

    if (!isAcceptedMember) {
      console.error(`[META-CALLBACK] ❌ User ${authenticatedUserId} is NOT authorized to manage account ${accountId}`);
      return NextResponse.redirect(
        redirectUrl("/dashboard/settings?tab=channels&error=auth_mismatch")
      );
    }
    console.log(`[META-CALLBACK] ✅ Team member ${authenticatedUserId} authorized for account ${accountId}`);
  }

  if (!["instagram", "facebook"].includes(platform) || !accountId) {
    console.error(`[META-CALLBACK] Invalid OAuth state: ${state}`);
    return NextResponse.redirect(
      redirectUrl("/dashboard/settings?tab=channels&error=invalid_state")
    );
  }

  // ─── Validate environment variables ───
  const META_APP_ID = process.env.NEXT_PUBLIC_META_APP_ID;
  const META_APP_SECRET = process.env.META_APP_SECRET;

  if (!META_APP_ID || !META_APP_SECRET) {
    console.error("[META-CALLBACK] Missing META_APP_ID or META_APP_SECRET env vars");
    return NextResponse.redirect(
      redirectUrl("/dashboard/settings?tab=channels&error=server_config")
    );
  }

  const callbackUrl = redirectUrl("/api/auth/meta-callback");
  console.log("[META-CALLBACK] Token exchange redirect_uri:", callbackUrl);

  // ─── Initialize the diagnostics record that we'll save at the end ───
  const diag = {
    account_id: accountId,
    authenticated_user_id: authenticatedUserId,  // The user who actually clicked "Connect"
    platform,
    token_exchange_short: null,
    debug_token_short: null,        // NEW: debug_token response for short-lived token
    debug_token_long: null,         // NEW: debug_token response for long-lived token
    token_exchange_long: null,
    granular_scopes: null,
    permissions: null,
    user_profile: null,
    strategy_accounts_short: null,   // Strategy F (NEW)
    strategy_accounts_long: null,    // Strategy A/B
    strategy_user_accounts: null,    // Strategy C
    strategy_businesses: null,       // Strategy D
    strategy_granular_pages: null,   // Strategy E
    final_page_id: null,
    final_page_name: null,
    final_outcome: null,
    error_detail: null,
    winning_strategy: null,
  };

  try {
    // ─── Step 1: Exchange code for short-lived user access token ───
    const tokenUrl =
      `${META_API_URL}/oauth/access_token?` +
      `client_id=${META_APP_ID}&` +
      `client_secret=${META_APP_SECRET}&` +
      `grant_type=authorization_code&` +
      `redirect_uri=${encodeURIComponent(callbackUrl)}&` +
      `code=${code}`;

    console.log("[META-CALLBACK] Exchanging code for token...");
    const tokenResponse = await fetch(tokenUrl, { method: "GET" });
    const tokenData = await tokenResponse.json();
    diag.token_exchange_short = {
      status: tokenResponse.status,
      // Don't log the actual token value, just metadata
      has_access_token: !!tokenData.access_token,
      token_type: tokenData.token_type,
      expires_in: tokenData.expires_in,
      granular_scopes: tokenData.granular_scopes,
      error: tokenData.error,
    };

    if (tokenData.error) {
      console.error("[META-CALLBACK] Token exchange failed:", JSON.stringify(tokenData.error));
      diag.final_outcome = "error";
      diag.error_detail = `Token exchange failed: ${tokenData.error.message || JSON.stringify(tokenData.error)}`;
      await saveDiagnostics(diag);
      return NextResponse.redirect(
        redirectUrl(`/dashboard/settings?tab=channels&error=${encodeURIComponent(tokenData.error.message || "token_exchange_failed")}`)
      );
    }

    const userAccessToken = tokenData.access_token;
    console.log("[META-CALLBACK] Token exchange successful");

    // ─── Step 1.5: Inspect the short-lived token with debug_token ───
    // This tells us EXACTLY what scopes + type + app the token has, which
    // is critical for debugging "No Facebook Pages found" — if the token
    // is missing business_management or has the wrong type, /me/accounts
    // returns [] even when the user has Pages.
    try {
      const debugUrl = `${META_API_URL}/debug_token?input_token=${encodeURIComponent(userAccessToken)}&access_token=${encodeURIComponent(META_APP_ID + "|" + META_APP_SECRET)}`;
      const debugRes = await fetch(debugUrl, { method: "GET" });
      const debugData = await debugRes.json();
      diag.debug_token_short = {
        status: debugRes.status,
        data: debugData.data,  // contains: scopes, type, app_id, expires_at, is_valid, etc.
        error: debugData.error,
      };
      console.log("[META-CALLBACK] debug_token (short-lived):", JSON.stringify({
        type: debugData.data?.type,
        scopes: debugData.data?.scopes,
        app_id: debugData.data?.app_id,
        is_valid: debugData.data?.is_valid,
        expires_at: debugData.data?.expires_at,
        data_access_expires_at: debugData.data?.data_access_expires_at,
      }));
    } catch (debugErr) {
      console.warn("[META-CALLBACK] debug_token call failed:", debugErr.message);
      diag.debug_token_short = { error: debugErr.message };
    }

    // Extract page IDs from granular_scopes if available
    let pageIdsFromScopes = [];
    if (tokenData.granular_scopes) {
      diag.granular_scopes = tokenData.granular_scopes;
      for (const scope of tokenData.granular_scopes) {
        if (scope.target_ids && scope.target_ids.length > 0) {
          for (const tid of scope.target_ids) {
            if (!pageIdsFromScopes.includes(tid)) {
              pageIdsFromScopes.push(tid);
            }
          }
        }
      }
      console.log("[META-CALLBACK] Page IDs from granular_scopes:", pageIdsFromScopes);
    }

    // ─── Step 2: Exchange for a long-lived user access token ───
    console.log("[META-CALLBACK] Got short-lived token, exchanging for long-lived...");
    const longLivedResponse = await fetch(
      `${META_API_URL}/oauth/access_token?` +
      `grant_type=fb_exchange_token&` +
      `client_id=${META_APP_ID}&` +
      `client_secret=${META_APP_SECRET}&` +
      `fb_exchange_token=${userAccessToken}`,
      { method: "GET" }
    );

    const longLivedData = await longLivedResponse.json();
    const longLivedToken = longLivedData.access_token || userAccessToken;
    diag.token_exchange_long = {
      status: longLivedResponse.status,
      has_access_token: !!longLivedData.access_token,
      token_type: longLivedData.token_type,
      expires_in: longLivedData.expires_in,
      error: longLivedData.error,
    };
    console.log("[META-CALLBACK] Got long-lived token");

    // ─── Step 2.5: Inspect the long-lived token with debug_token ───
    // Sometimes the long-lived exchange drops scopes (e.g. business_management).
    // Comparing debug_token_short vs debug_token_long will reveal this.
    try {
      const debugUrl = `${META_API_URL}/debug_token?input_token=${encodeURIComponent(longLivedToken)}&access_token=${encodeURIComponent(META_APP_ID + "|" + META_APP_SECRET)}`;
      const debugRes = await fetch(debugUrl, { method: "GET" });
      const debugData = await debugRes.json();
      diag.debug_token_long = {
        status: debugRes.status,
        data: debugData.data,
        error: debugData.error,
      };
      console.log("[META-CALLBACK] debug_token (long-lived):", JSON.stringify({
        type: debugData.data?.type,
        scopes: debugData.data?.scopes,
        is_valid: debugData.data?.is_valid,
        expires_at: debugData.data?.expires_at,
      }));

      // ⚠️ If scopes differ between short and long, log a warning
      const shortScopes = diag.debug_token_short?.data?.scopes || [];
      const longScopes = debugData.data?.scopes || [];
      const missingInLong = shortScopes.filter(s => !longScopes.includes(s));
      if (missingInLong.length > 0) {
        console.warn("[META-CALLBACK] ⚠️ Long-lived token is MISSING scopes that short-lived had:", missingInLong);
      }
    } catch (debugErr) {
      console.warn("[META-CALLBACK] debug_token (long) call failed:", debugErr.message);
      diag.debug_token_long = { error: debugErr.message };
    }

    // ─── Step 3: Check what permissions were actually granted ───
    const permsCheck = await graphGet(
      `${META_API_URL}/me/permissions?access_token=${longLivedToken}`
    );
    diag.permissions = permsCheck;
    const permsData = permsCheck.body || {};
    const grantedPerms = (permsData.data || []).filter(p => p.status === 'granted').map(p => p.permission);
    const declinedPerms = (permsData.data || []).filter(p => p.status === 'declined').map(p => p.permission);
    console.log("[META-CALLBACK] Granted:", grantedPerms.join(", "));
    if (declinedPerms.length > 0) {
      console.warn("[META-CALLBACK] Declined:", declinedPerms.join(", "));
    }

    // Also fetch /me to confirm WHO the user is
    const meCheck = await graphGet(
      `${META_API_URL}/me?fields=id,name,email&access_token=${longLivedToken}`
    );
    diag.user_profile = meCheck;
    console.log("[META-CALLBACK] User profile:", meCheck.body?.id, meCheck.body?.name, meCheck.body?.email);

    // ─── Step 4: Get the user's Facebook Pages (multiple fallback strategies) ───

    let pageId = null;
    let pageAccessToken = null;
    let pageName = null;

    // ───── Strategy F (NEW): Try /me/accounts with the SHORT-LIVED token ─────
    // The long-lived exchange sometimes loses the granular context that lets
    // /me/accounts return pages. Try the short-lived token first.
    {
      console.log("[META-CALLBACK] Strategy F: /me/accounts with SHORT-LIVED token...");
      const r = await graphGet(
        `${META_API_URL}/me/accounts?fields=id,name,access_token,picture{url}&access_token=${userAccessToken}`
      );
      diag.strategy_accounts_short = r;
      console.log("[META-CALLBACK] Strategy F result:", r.body?.data?.length || 0, "pages");

      if (r.body?.data && r.body.data.length > 0) {
        const page = r.body.data[0];
        pageId = page.id;
        pageAccessToken = page.access_token;
        pageName = page.name;
        diag.winning_strategy = "F";
        console.log(`[META-CALLBACK] Found Page via Strategy F: ${pageName} (${pageId})`);
      }
    }

    // ───── Strategy A: Standard /me/accounts endpoint (long-lived token) ─────
    if (!pageId) {
      console.log("[META-CALLBACK] Strategy A: /me/accounts with long-lived token...");
      const r = await graphGet(
        `${META_API_URL}/me/accounts?fields=id,name,access_token,picture{url}&access_token=${longLivedToken}`
      );
      diag.strategy_accounts_long = r;
      console.log("[META-CALLBACK] Strategy A result:", r.body?.data?.length || 0, "pages");

      if (r.body?.data && r.body.data.length > 0) {
        const page = r.body.data[0];
        pageId = page.id;
        pageAccessToken = page.access_token;
        pageName = page.name;
        diag.winning_strategy = "A";
        console.log(`[META-CALLBACK] Found Page via Strategy A: ${pageName} (${pageId})`);
      }
    }

    // ───── Strategy B: Try /me/accounts with broader fields + limit=100 ─────
    if (!pageId) {
      console.log("[META-CALLBACK] Strategy B: /me/accounts limit=100...");
      const r = await graphGet(
        `${META_API_URL}/me/accounts?fields=id,name,access_token&limit=100&access_token=${longLivedToken}`
      );
      // Merge into the same diagnostic slot as A (they're the same endpoint, just different params)
      if (!diag.strategy_accounts_long) diag.strategy_accounts_long = r;
      else diag.strategy_accounts_long_strategy_b = r;
      console.log("[META-CALLBACK] Strategy B result:", r.body?.data?.length || 0, "pages");

      if (r.body?.data && r.body.data.length > 0) {
        const page = r.body.data[0];
        pageId = page.id;
        pageAccessToken = page.access_token;
        pageName = page.name;
        diag.winning_strategy = "B";
        console.log(`[META-CALLBACK] Found Page via Strategy B: ${pageName} (${pageId})`);
      }
    }

    // ───── Strategy C: Get user ID first, then /{user-id}/accounts ─────
    if (!pageId) {
      console.log("[META-CALLBACK] Strategy C: /{user-id}/accounts...");
      const userId = meCheck.body?.id;
      if (userId) {
        const r = await graphGet(
          `${META_API_URL}/${userId}/accounts?fields=id,name,access_token&access_token=${longLivedToken}`
        );
        diag.strategy_user_accounts = r;
        console.log("[META-CALLBACK] Strategy C result:", r.body?.data?.length || 0, "pages");

        if (r.body?.data && r.body.data.length > 0) {
          const page = r.body.data[0];
          pageId = page.id;
          pageAccessToken = page.access_token;
          pageName = page.name;
          diag.winning_strategy = "C";
          console.log(`[META-CALLBACK] Found Page via Strategy C: ${pageName} (${pageId})`);
        }
      }
    }

    // ───── Strategy D: /me/businesses → owned_pages ─────
    if (!pageId) {
      console.log("[META-CALLBACK] Strategy D: Business Manager → owned_pages...");
      try {
        const r = await graphGet(
          `${META_API_URL}/me/businesses?fields=id,name,owned_pages{id,name,access_token}&access_token=${longLivedToken}`
        );
        diag.strategy_businesses = r;
        console.log("[META-CALLBACK] Strategy D result:", r.body?.data?.length || 0, "businesses");

        if (r.body?.data) {
          for (const biz of r.body.data) {
            if (biz.owned_pages?.data?.length > 0) {
              const page = biz.owned_pages.data[0];
              pageId = page.id;
              pageName = page.name;
              if (page.access_token) {
                pageAccessToken = page.access_token;
              } else {
                const tokenRes = await graphGet(
                  `${META_API_URL}/${page.id}?fields=access_token&access_token=${longLivedToken}`
                );
                pageAccessToken = tokenRes.body?.access_token;
              }
              diag.winning_strategy = "D";
              console.log(`[META-CALLBACK] Found Page via Strategy D: ${pageName} (${pageId})`);
              break;
            }
          }
        }
      } catch (bizErr) {
        console.warn("[META-CALLBACK] Strategy D error:", bizErr.message);
      }
    }

    // ───── Strategy E: Use page IDs from granular_scopes (NPE) ─────
    if (!pageId && pageIdsFromScopes.length > 0) {
      console.log("[META-CALLBACK] Strategy E: direct page lookup via granular_scopes target_ids...");
      const eResults = [];
      for (const pid of pageIdsFromScopes) {
        try {
          const r = await graphGet(
            `${META_API_URL}/${pid}?fields=id,name,access_token&access_token=${longLivedToken}`
          );
          eResults.push({ page_id: pid, response: r });
          console.log("[META-CALLBACK] Strategy E page:", r.body?.id, r.body?.name || "unnamed");

          if (r.body?.id && !r.body?.error) {
            pageId = r.body.id;
            pageName = r.body.name || "Sellora Page";
            if (r.body.access_token) {
              pageAccessToken = r.body.access_token;
            } else {
              // For New Pages Experience, the user token IS the page token
              pageAccessToken = longLivedToken;
            }
            diag.winning_strategy = "E";
            console.log(`[META-CALLBACK] Found Page via Strategy E: ${pageName} (${pageId})`);
            break;
          }
        } catch (e) {
          eResults.push({ page_id: pid, error: e.message });
          console.warn(`[META-CALLBACK] Strategy E error for page ${pid}:`, e.message);
        }
      }
      diag.strategy_granular_pages = eResults;
    }

    // ─── If we STILL have no page, save diagnostics and redirect with error ───
    if (!pageId) {
      console.warn("[META-CALLBACK] ALL strategies failed. User has no accessible Facebook Pages.");

      const debugInfo = `granted=${grantedPerms.join(',')}&declined=${declinedPerms.join(',')}`;

      const pagesPermDeclined = declinedPerms.some(p =>
        ['pages_show_list', 'pages_messaging', 'pages_read_engagement'].includes(p)
      );

      diag.final_outcome = pagesPermDeclined ? "pages_perm_declined" : "no_pages";
      diag.error_detail = debugInfo;
      await saveDiagnostics(diag);

      if (pagesPermDeclined) {
        return NextResponse.redirect(
          redirectUrl(`/dashboard/settings?tab=channels&error=pages_perm_declined&debug=${encodeURIComponent(debugInfo)}`)
        );
      }
      return NextResponse.redirect(
        redirectUrl(`/dashboard/settings?tab=channels&error=no_pages&debug=${encodeURIComponent(debugInfo)}`)
      );
    }

    console.log(`[META-CALLBACK] Using Page: ${pageName} (${pageId})`);
    diag.final_page_id = pageId;
    diag.final_page_name = pageName;

    const supabase = getSupabase();

    // ─── Step 4.5: Prevent duplicate page_id connections ───
    try {
      const { data: existingFbAccounts } = await supabase
        .from("accounts")
        .select("id, email, business_name")
        .eq("facebook_page_id", pageId)
        .neq("id", accountId);

      if (existingFbAccounts && existingFbAccounts.length > 0) {
        console.warn(`[META-CALLBACK] Page ${pageId} is currently connected to ${existingFbAccounts.length} other account(s). Clearing them.`);
        for (const existingAcct of existingFbAccounts) {
          await supabase
            .from("accounts")
            .update({
              facebook_page_id: null,
              facebook_access_token: null,
              facebook_connected: false,
              instagram_page_id: null,
              instagram_access_token: null,
              instagram_connected: false,
            })
            .eq("id", existingAcct.id);
        }
      }

      const { data: existingIgAccounts } = await supabase
        .from("accounts")
        .select("id, email, business_name")
        .eq("instagram_page_id", pageId)
        .neq("id", accountId);

      if (existingIgAccounts && existingIgAccounts.length > 0) {
        for (const existingAcct of existingIgAccounts) {
          if (existingFbAccounts?.some(a => a.id === existingAcct.id)) continue;
          await supabase
            .from("accounts")
            .update({
              instagram_page_id: null,
              instagram_access_token: null,
              instagram_connected: false,
            })
            .eq("id", existingAcct.id);
        }
      }
    } catch (dupCheckErr) {
      console.warn("[META-CALLBACK] Duplicate check error (non-fatal):", dupCheckErr.message);
    }

    // ─── Step 5: Safe Token Replacement Check for Opt-In Facebook Comments Reconnect ───
    if (isFacebookCommentsReconnect) {
      const tokenCheck = await inspectMetaToken({
        inputToken: longLivedToken,
        appId: META_APP_ID,
        appSecret: META_APP_SECRET,
      });
      const safety = validateSafeTokenReplacement({
        inspection: tokenCheck,
        requiredBaseScopes: ["pages_show_list", "pages_messaging", "pages_manage_metadata", "pages_read_engagement"],
        requiredAddedScopes: ["pages_read_user_content", "pages_manage_engagement"],
        expectedAppId: META_APP_ID,
      });
      if (!safety.safe) {
        console.warn("[META-CALLBACK] Unsafe FB comments reconnect rejected (existing token preserved):", safety.message);
        return NextResponse.redirect(
          redirectUrl(`/dashboard/settings?tab=channels&error=${encodeURIComponent(safety.error)}`)
        );
      }
    }

    // ─── Step 5: Always connect Facebook Messenger ───
    const { error: fbUpdateError } = await supabase
      .from("accounts")
      .update({
        facebook_page_id: pageId,
        facebook_access_token: encryptToken(pageAccessToken),
        facebook_connected: true,
        meta_user_access_token: encryptToken(longLivedToken),
      })
      .eq("id", accountId);

    if (fbUpdateError) {
      console.error("[META-CALLBACK] Facebook DB update failed:", fbUpdateError);
    } else {
      console.log(`[META-CALLBACK] Facebook connected: ${pageName}`);
    }

    // ─── Step 5b: Subscribe the Page to Meta Webhooks (CRITICAL for live DMs + optional feed) ───
    try {
      const subscribedFields = isFacebookCommentsReconnect
        ? "messages,messaging_postbacks,message_deliveries,message_reads,feed"
        : "messages,messaging_postbacks,message_deliveries,message_reads";
      console.log(`[META-CALLBACK] Subscribing page ${pageId} to Meta Webhooks (${subscribedFields})...`);
      const subRes = await fetch(
        `${META_API_URL}/${pageId}/subscribed_apps?subscribed_fields=${subscribedFields}&access_token=${pageAccessToken}`,
        { method: "POST" }
      );
      const subData = await subRes.json();
      console.log("[META-CALLBACK] Subscribed apps response:", JSON.stringify(subData));
    } catch (subErr) {
      console.warn("[META-CALLBACK] Failed to subscribe page to webhooks:", subErr.message);
    }

    // ─── Step 6: Try to connect Instagram via the Page's IG Business Account ───
    let instagramConnected = false;
    try {
      console.log("[META-CALLBACK] Checking page", pageId, "for IG Business Account using USER token...");
      
      // Query using User Token (longLivedToken) — Page Tokens often fail to see instagram_business_account
      let igAccountResponse = await fetch(
        `${META_API_URL}/${pageId}?fields=instagram_business_account{id,name,username,profile_picture_url},connected_instagram_account{id,name,username}&access_token=${longLivedToken}`,
        { method: "GET" }
      );
      let igAccountData = await igAccountResponse.json();

      // If user token didn't return it, try page token
      if (!igAccountData.instagram_business_account && !igAccountData.connected_instagram_account) {
        igAccountResponse = await fetch(
          `${META_API_URL}/${pageId}?fields=instagram_business_account{id,name,username,profile_picture_url},connected_instagram_account{id,name,username}&access_token=${pageAccessToken}`,
          { method: "GET" }
        );
        igAccountData = await igAccountResponse.json();
      }

      console.log("[META-CALLBACK] IG lookup response (full):", JSON.stringify(igAccountData));

      const igAccount = igAccountData.instagram_business_account || igAccountData.connected_instagram_account;

      if (igAccount) {
        // Explicitly subscribe the Instagram Business Account ID to webhooks
        try {
          console.log(`[META-CALLBACK] Subscribing IG Account ${igAccount.id} to Meta Webhooks...`);
          const igSubRes = await fetch(
            `${META_API_URL}/${igAccount.id}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,message_deliveries,message_reads&access_token=${pageAccessToken}`,
            { method: "POST" }
          );
          const igSubData = await igSubRes.json();
          console.log("[META-CALLBACK] IG Subscribed apps response:", JSON.stringify(igSubData));
        } catch (igSubErr) {
          console.warn("[META-CALLBACK] Failed to subscribe IG account to webhooks:", igSubErr.message);
        }

        const { error: igUpdateError } = await supabase
          .from("accounts")
          .update({
            instagram_page_id: igAccount.id || pageId,
            instagram_access_token: encryptToken(pageAccessToken),
            instagram_connected: true,
          })
          .eq("id", accountId);

        if (igUpdateError) {
          console.error("[META-CALLBACK] Instagram DB update failed:", igUpdateError);
        } else {
          instagramConnected = true;
          console.log(`[META-CALLBACK] Instagram connected: @${igAccount.username || igAccount.id}`);
        }
      } else {
        console.log("[META-CALLBACK] ❌ No IG on first page. Trying ALL pages with IG field...");
        const allPagesResponse = await fetch(
          `${META_API_URL}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username},connected_instagram_account{id,username}&limit=100&access_token=${longLivedToken}`,
          { method: "GET" }
        );
        const allPagesData = await allPagesResponse.json();

        if (allPagesData.data) {
          for (const p of allPagesData.data) {
            const pageIg = p.instagram_business_account || p.connected_instagram_account;
            if (pageIg && pageIg.id) {
              console.log(`[META-CALLBACK] ✅ Found IG on page: ${p.name}`);
              const { error: igUpdateError } = await supabase
                .from("accounts")
                .update({
                  instagram_page_id: pageIg.id,
                  instagram_access_token: encryptToken(p.access_token),
                  instagram_connected: true,
                })
                .eq("id", accountId);

              if (!igUpdateError) {
                instagramConnected = true;
                console.log(`[META-CALLBACK] Instagram connected: @${pageIg.username || pageIg.id}`);
                break;
              }
            }
          }
        }

        if (!instagramConnected) {
          console.log("[META-CALLBACK] ❌ No Instagram Business Account linked to ANY page");
        }
      }
    } catch (igErr) {
      console.warn("[META-CALLBACK] IG lookup error:", igErr.message);
    }

    // ─── Step 7: Save diagnostics and redirect ───
    // Facebook is ALWAYS connected at this point (Step 5 succeeded).
    // Instagram may or may not be connected (depends on whether the Page
    // has an IG Business Account linked).
    //
    // For Instagram connects where IG wasn't found, we show a WARNING
    // (not an error) — Facebook is still connected, and the user can
    // link their IG Business Account later.
    if (platform === "instagram" && !instagramConnected) {
      diag.final_outcome = "facebook_connected_ig_not_found";
    } else {
      diag.final_outcome = "success";
    }
    await saveDiagnostics(diag);

    if (platform === "instagram" && !instagramConnected) {
      // Redirect with a warning param (not error) — Facebook is connected,
      // but IG Business Account wasn't found. The settings page will show
      // a friendly message explaining how to link IG.
      return NextResponse.redirect(
        redirectUrl("/dashboard/settings?tab=channels&connected=facebook&ig_warning=no_ig_business_account")
      );
    }

    return NextResponse.redirect(
      redirectUrl(`/dashboard/settings?tab=channels&connected=${platform}`)
    );

  } catch (err) {
    console.error("[META-CALLBACK] Unhandled error:", err);
    diag.final_outcome = "error";
    diag.error_detail = err.message;
    await saveDiagnostics(diag);
    return NextResponse.redirect(
      redirectUrl(`/dashboard/settings?tab=channels&error=${encodeURIComponent(err.message || "unknown_error")}`)
    );
  }
}

/**
 * Save the diagnostics record to the meta_oauth_debug table.
 * Failures here are non-fatal — we still want the  OAuth flow to complete.
 */
async function saveDiagnostics(diag) {
  try {
    const supabase = getSupabase();
    const { error } = await supabase
      .from("meta_oauth_debug")
      .insert(diag);
    if (error) {
      console.warn("[META-CALLBACK] Failed to save diagnostics:", error.message);
    } else {
      console.log("[META-CALLBACK] ✅ Diagnostics saved to meta_oauth_debug");
    }
  } catch (e) {
    console.warn("[META-CALLBACK] Diagnostics save error (non-fatal):", e.message);
  }
}

/**
 * Isolated callback handler for Meta Instagram API with Unified Login (`config_id`).
 *
 * - Validates signed CSRF state + expiry + optional cookie nonce + authenticated user
 * - Exchanges authorization code using Meta App ID/Secret and exact redirect_uri
 * - Preserves Business Integration System User Access Tokens (SUAT) or exchanges
 *   short-lived tokens for 60-day long-lived tokens
 * - Discovers Instagram Professional Accounts WITHOUT requiring a Facebook Page
 * - Stores encrypted Instagram token & IG Account ID without touching Facebook Messenger
 * - Subscribes the IG Account to `messages,messaging_postbacks,messaging_seen`
 */
async function handleInstagramUnifiedCallback({
  code,
  state,
  authenticatedUserId,
  igStateCookieNonce,
  redirectUrl,
}) {
  const clearCookieRedirect = (path) => {
    const res = NextResponse.redirect(redirectUrl(path));
    res.cookies.set(INSTAGRAM_STATE_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/api/auth/meta-callback",
      maxAge: 0,
    });
    return res;
  };

  // 1. Require authenticated Sellora session
  if (!authenticatedUserId) {
    console.error("[IG-UNIFIED-CALLBACK] No authenticated user session — rejecting.");
    return clearCookieRedirect("/dashboard/settings?tab=channels&error=auth_required");
  }

  // 2. Verify signed OAuth state (HMAC signature, TTL, and cookie nonce if present)
  const verifiedState = verifyInstagramOAuthState(state, {
    expectedNonce: igStateCookieNonce || undefined,
  });

  if (!verifiedState.valid) {
    console.error("[IG-UNIFIED-CALLBACK] State verification failed:", verifiedState.error);
    return clearCookieRedirect(
      `/dashboard/settings?tab=channels&error=${encodeURIComponent(verifiedState.error || "invalid_state")}`
    );
  }

  const { accountId, userId: stateUserId } = verifiedState;

  // 3. Verify authenticated user matches state initiator and can manage accountId
  if (authenticatedUserId !== stateUserId) {
    console.error("[IG-UNIFIED-CALLBACK] Authenticated user does not match state initiator");
    return clearCookieRedirect("/dashboard/settings?tab=channels&error=auth_mismatch");
  }

  const supabase = getSupabase();
  if (authenticatedUserId !== accountId) {
    const { data: membership } = await supabase
      .from("team_members")
      .select("id, role, invite_status, status")
      .eq("user_id", authenticatedUserId)
      .eq("account_id", accountId)
      .maybeSingle();

    const isAcceptedMember =
      membership &&
      membership.invite_status === "accepted" &&
      (membership.status === "active" || membership.status === null || membership.status === undefined);

    if (!isAcceptedMember) {
      console.error("[IG-UNIFIED-CALLBACK] User is not authorized to manage target workspace");
      return clearCookieRedirect("/dashboard/settings?tab=channels&error=auth_mismatch");
    }
  }

  // 4. Validate Meta App configuration
  const { appId, appSecret, redirectUri } = getInstagramUnifiedConfig();
  if (!appId || !appSecret) {
    console.error("[IG-UNIFIED-CALLBACK] Missing META_APP_ID or META_APP_SECRET");
    return clearCookieRedirect("/dashboard/settings?tab=channels&error=server_config");
  }

  const diag = {
    account_id: accountId,
    authenticated_user_id: authenticatedUserId,
    platform: "instagram",
    token_exchange_short: null,
    debug_token_short: null,
    token_exchange_long: null,
    debug_token_long: null,
    granular_scopes: null,
    permissions: null,
    final_page_id: null,
    final_page_name: null,
    final_outcome: null,
    error_detail: null,
    winning_strategy: null,
  };

  try {
    // 5. Exchange authorization code for access token
    const exchange = await exchangeInstagramCodeForToken({
      code,
      appId,
      appSecret,
      redirectUri,
    });

    diag.token_exchange_short = {
      status: exchange.status || null,
      has_access_token: !!exchange.ok,
      token_type: exchange.tokenType || null,
      expires_in: exchange.expiresIn ?? null,
      granular_scopes: exchange.granularScopes || null,
      error: exchange.ok ? null : exchange.errorMessage,
    };

    if (!exchange.ok) {
      console.error("[IG-UNIFIED-CALLBACK] Token exchange failed:", exchange.error, exchange.errorCode);
      diag.final_outcome = "error";
      diag.error_detail = exchange.errorMessage;
      await saveDiagnostics(diag);
      return clearCookieRedirect(
        `/dashboard/settings?tab=channels&error=${encodeURIComponent(exchange.errorMessage || "token_exchange_failed")}`
      );
    }

    // 6. Inspect token via debug_token and strictly validate SUAT (Never-expiring SYSTEM_USER)
    //    NEVER call fb_exchange_token on a SUAT or mask unexpected token types.
    const inspection = await inspectMetaToken({
      inputToken: exchange.accessToken,
      appId,
      appSecret,
    });

    diag.debug_token_short = inspection.ok
      ? { status: inspection.status, data: inspection.data }
      : { error: inspection.error };

    diag.granular_scopes = [
      ...(exchange.granularScopes || []),
      ...(inspection.ok ? inspection.data.granularScopes || [] : []),
    ];

    const suatCheck = validateSystemUserAccessToken(inspection);
    diag.permissions = {
      granted: inspection.ok ? inspection.data.scopes : [],
      token_type: suatCheck.tokenType || null,
      validation_ok: suatCheck.ok,
      validation_error: suatCheck.ok ? null : suatCheck.error,
    };

    if (!suatCheck.ok) {
      console.error("[IG-UNIFIED-CALLBACK] SUAT validation failed:", suatCheck.error, suatCheck.message);
      diag.final_outcome = suatCheck.error;
      diag.error_detail = suatCheck.message;
      await saveDiagnostics(diag);
      return clearCookieRedirect(
        `/dashboard/settings?tab=channels&error=${encodeURIComponent(suatCheck.error)}`
      );
    }

    // Preserve the validated SYSTEM_USER token as-is (no fb_exchange_token exchange)
    const systemUserAccessToken = exchange.accessToken;
    diag.token_exchange_long = {
      skipped: true,
      reason: "Validated non-expiring SYSTEM_USER access token (SUAT) preserved as-is",
    };

    // 7. Discover Instagram Professional Account(s) strictly via /me/assigned_instagram_accounts
    //    NEVER silently fall back to an unrelated Facebook Page or claim success on empty.
    const discovery = await discoverAssignedInstagramAccounts({
      accessToken: systemUserAccessToken,
      tokenInspection: inspection,
    });

    diag.strategy_accounts_long = discovery.ok
      ? { endpoint: discovery.endpoint, count: discovery.accounts.length }
      : { diagnostics: discovery.diagnostics };
    diag.winning_strategy = discovery.ok ? "assigned_instagram_accounts" : null;

    if (!discovery.ok || !discovery.selectedAccount) {
      console.warn(
        "[IG-UNIFIED-CALLBACK] No assigned Instagram account returned:",
        discovery.error,
        JSON.stringify(discovery.diagnostics)
      );
      diag.final_outcome = discovery.error || "no_assigned_instagram_accounts";
      diag.error_detail =
        discovery.diagnostics?.probableCauses?.join(" | ") ||
        "No assigned Instagram Professional Account returned by /me/assigned_instagram_accounts";
      await saveDiagnostics(diag);
      return clearCookieRedirect(
        `/dashboard/settings?tab=channels&error=${encodeURIComponent(discovery.error || "no_assigned_instagram_accounts")}`
      );
    }

    const igAccount = discovery.selectedAccount;
    diag.final_page_id = igAccount.id;
    diag.final_page_name = igAccount.username || igAccount.name || igAccount.id;

    // 8. Prevent duplicate Instagram account connections across other Sellora workspaces
    //    STRICT ISOLATION: NEVER modify facebook_page_id / facebook_access_token / facebook_connected
    try {
      const existingIgAccounts = await findAccountsByInstagramId(supabase, igAccount.id, {
        excludeAccountId: accountId,
      });

      for (const existingAcct of existingIgAccounts) {
        await clearInstagramConnection(supabase, existingAcct.id);
      }
    } catch (dupErr) {
      console.warn("[IG-UNIFIED-CALLBACK] Duplicate check warning (non-fatal):", dupErr.message);
    }

    // 9. Persist encrypted SUAT + canonical `instagram_account_id` (mirrored to `instagram_page_id`)
    //    Messenger columns are NEVER touched.
    const { error: igUpdateError } = await persistInstagramConnection(supabase, accountId, {
      igAccountId: igAccount.id,
      encryptedToken: encryptToken(systemUserAccessToken),
      handle: igAccount.username,
    });

    if (igUpdateError) {
      console.error("[IG-UNIFIED-CALLBACK] Failed to save Instagram connection:", igUpdateError.message);
      diag.final_outcome = "error";
      diag.error_detail = igUpdateError.message;
      await saveDiagnostics(diag);
      return clearCookieRedirect("/dashboard/settings?tab=channels&error=db_save_failed");
    }

    // 10. Read-only check of account-level webhook subscription (`GET /{igAccountId}/subscribed_apps`)
    //     App-level fields & account-level toggle are managed in Meta App Dashboard (no unsupported POST).
    const subCheck = await checkInstagramWebhookSubscription({
      igAccountId: igAccount.id,
      accessToken: systemUserAccessToken,
      appId,
    });
    diag.debug_token_long = { webhook_subscription_check: subCheck };
    if (!subCheck.ok) {
      console.warn("[IG-UNIFIED-CALLBACK] Read-only webhook subscription check warning:", subCheck.error);
    } else if (!subCheck.subscribed) {
      console.warn(
        `[IG-UNIFIED-CALLBACK] App ${appId} is not yet listed on GET /${igAccount.id}/subscribed_apps — ensure the account Webhook Subscription toggle is enabled in Meta App Dashboard.`
      );
    }

    diag.final_outcome = "success";
    await saveDiagnostics(diag);

    return clearCookieRedirect("/dashboard/settings?tab=channels&connected=instagram");
  } catch (err) {
    console.error("[IG-UNIFIED-CALLBACK] Unhandled error:", err.message);
    diag.final_outcome = "error";
    diag.error_detail = err.message;
    await saveDiagnostics(diag);
    return clearCookieRedirect(
      `/dashboard/settings?tab=channels&error=${encodeURIComponent(err.message || "unknown_error")}`
    );
  }
}
