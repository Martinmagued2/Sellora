/**
 * Meta OAuth Connection — initiates platform-specific Meta OAuth flows
 * GET /api/auth/meta-connect?platform=facebook|instagram
 *
 * - platform=instagram:
 *     Uses Meta's Instagram API with Unified Login (Facebook Login for Business)
 *     with `config_id`, signed CSRF `state` token + HttpOnly nonce cookie, and
 *     the registered redirect URI (`https://www.sellorachat.com/api/auth/meta-callback`).
 *     Requests ONLY the permissions configured in the Unified Login config
 *     (`instagram_basic`, `instagram_manage_messages`) without requiring a Facebook Page.
 *
 * - platform=facebook:
 *     Preserves the existing Facebook Messenger OAuth flow untouched so Messenger
 *     remains completely isolated and unaffected.
 */

import { NextResponse } from "next/server";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import {
  INSTAGRAM_STATE_COOKIE,
  INSTAGRAM_STATE_TTL_MS,
  getInstagramUnifiedConfig,
  createInstagramOAuthState,
  buildInstagramUnifiedLoginUrl,
} from "@/lib/instagram/unified-login";

export async function GET(req) {
  const { searchParams } = new URL(req.url);
  const platform = searchParams.get("platform") || "facebook";

  if (!["instagram", "facebook"].includes(platform)) {
    return NextResponse.json({ error: "Invalid platform" }, { status: 400 });
  }

  // Resolve the authenticated user from the Supabase session
  const { createServerClient } = await import("@supabase/ssr");
  const { cookies: getCookies } = await import("next/headers");

  let user = null;
  try {
    const cookieStore = await getCookies();
    const supabaseAuth = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      { cookies: { getAll() { return cookieStore.getAll(); } } }
    );
    const { data: { user: authUser }, error: authErr } = await supabaseAuth.auth.getUser();
    if (!authErr && authUser) {
      user = authUser;
    }
  } catch (e) {
    console.warn("[META-CONNECT] Could not verify user session:", e.message);
  }

  if (!user) {
    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("redirect", `/api/auth/meta-connect?platform=${platform}`);
    return NextResponse.redirect(loginUrl);
  }

  // Resolve workspace accountId (supports both account owners and accepted team members)
  let accountId = user.id;
  try {
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    if (effectiveAccountId) accountId = effectiveAccountId;
  } catch {
    accountId = user.id;
  }

  // ─── Instagram Unified Login Flow (config_id) ───
  const enableComments =
    searchParams.get("enable_comments") === "1" &&
    process.env.ENABLE_META_COMMENTS_OAUTH === "true";

  if (platform === "instagram") {
    const { appId, configId, redirectUri } = getInstagramUnifiedConfig();
    const effectiveConfigId =
      enableComments && process.env.META_INSTAGRAM_COMMENTS_CONFIG_ID
        ? process.env.META_INSTAGRAM_COMMENTS_CONFIG_ID
        : configId;

    if (!appId) {
      return NextResponse.json({ error: "META_APP_ID not configured" }, { status: 500 });
    }
    if (!effectiveConfigId) {
      return NextResponse.json(
        { error: "META_INSTAGRAM_CONFIG_ID not configured" },
        { status: 500 }
      );
    }

    let stateObj;
    try {
      stateObj = createInstagramOAuthState({ accountId, userId: user.id });
    } catch (err) {
      console.error("[META-CONNECT] Failed to create Instagram OAuth state:", err.message);
      return NextResponse.json({ error: "OAuth state configuration error" }, { status: 500 });
    }

    const authUrl = buildInstagramUnifiedLoginUrl({
      appId,
      configId: effectiveConfigId,
      redirectUri,
      state: stateObj.state,
    });

    const response = NextResponse.redirect(authUrl);
    response.cookies.set(INSTAGRAM_STATE_COOKIE, stateObj.nonce, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/api/auth/meta-callback",
      maxAge: Math.floor(INSTAGRAM_STATE_TTL_MS / 1000),
    });
    return response;
  }

  // ─── Facebook Messenger Flow (Preserved Unchanged) ───
  const appId = process.env.NEXT_PUBLIC_META_APP_ID || process.env.META_APP_ID;
  if (!appId) {
    return NextResponse.json({ error: "META_APP_ID not configured" }, { status: 500 });
  }

  const redirectUri = `${process.env.NEXT_PUBLIC_APP_URL || "https://sellorachat.com"}/api/auth/meta-callback`;

  const baseScopes = [
    "pages_show_list",
    "pages_messaging",
    "pages_manage_metadata",
    "instagram_basic",
    "instagram_manage_messages",
    "pages_read_engagement",
    "business_management",
  ];
  const scopes = (
    enableComments
      ? [...baseScopes, "pages_read_user_content", "pages_manage_engagement"]
      : baseScopes
  ).join(",");

  // State format: "facebook_{accountId}" (Messenger unchanged) or "facebookcomments_{accountId}" (opt-in comments reconnect)
  const state = `${enableComments ? "facebookcomments" : platform}_${accountId}`;

  const authUrl = `https://www.facebook.com/v25.0/dialog/oauth?` +
    `client_id=${appId}` +
    `&redirect_uri=${encodeURIComponent(redirectUri)}` +
    `&scope=${encodeURIComponent(scopes)}` +
    `&response_type=code` +
    `&auth_type=rerequest` +
    `&state=${encodeURIComponent(state)}`;

  return NextResponse.redirect(authUrl);
}
