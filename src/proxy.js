import { createServerClient } from "@supabase/ssr";
import { NextResponse } from "next/server";
import { checkRateLimit, rateLimitResponse, createRateLimitKey } from "@/lib/rate-limit";
import {
  TWO_FA_COOKIE_NAME,
  getSessionFingerprint,
  verifyTwoFactorSessionToken,
} from "@/lib/two-factor-session";

// API routes exempted from interactive per-session 2FA (2FA verification itself, public webhooks/widgets, cron/API-key endpoints)
const TWO_FA_EXEMPT_API_PREFIXES = [
  "/api/auth/2fa/verify",
  "/api/auth/2fa/status",
  "/api/auth/callback",
  "/api/auth/logout",
  "/api/webhooks/",
  "/api/cron/",
  "/api/health",
  "/api/platform-reviews",
  "/api/reviews",
  "/api/platform-reviews",
  "/api/csat/respond",
  "/api/ai/website-assistant",
  "/api/live-chat/widget",
  "/api/widget/",
  "/api/orders/public-checkout",
  "/api/orders/verify-payment-screenshot",
  "/api/store/",
  "/api/v1/",
];

function isTwoFactorExemptApi(pathname, method) {
  if (pathname === "/api/platform-reviews" && method !== "GET") return false;
  return TWO_FA_EXEMPT_API_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export async function proxy(request) {
  let supabaseResponse = NextResponse.next({ request });

  // ─── White-Label Custom Domain Routing ───
  const hostname = request.headers.get("host") || "";
  const isMainDomain =
    hostname.includes("sellorachat.com") ||
    hostname.includes("localhost") ||
    hostname.includes("vercel.app");

  if (!isMainDomain && process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY) {
    try {
      const { createClient } = await import("@supabase/supabase-js");
      const supabase = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL,
        process.env.SUPABASE_SERVICE_ROLE_KEY
      );
      const { data: account } = await supabase
        .from("accounts")
        .select("id, business_name, branding_primary_color, branding_logo_url, hide_sellora_branding, is_whitelabel")
        .eq("custom_domain", hostname)
        .maybeSingle();

      if (account) {
        supabaseResponse.headers.set("x-whitelabel-account-id", account.id);
        supabaseResponse.headers.set("x-whitelabel-business-name", account.business_name || "");
        supabaseResponse.headers.set("x-whitelabel-primary-color", account.branding_primary_color || "#6366F1");
        supabaseResponse.headers.set("x-whitelabel-logo-url", account.branding_logo_url || "");
        supabaseResponse.headers.set("x-whitelabel-hide-branding", String(account.hide_sellora_branding || false));
      }
    } catch {
      // Non-critical — continue without white-label headers
    }
  }

  // ─── Rate Limiting ───
  const pathname = request.nextUrl.pathname;
  const method = request.method;

  if (!(method === "GET" && !pathname.startsWith("/api/"))) {
    let rateLimitTier = "api";

    if (
      pathname.startsWith("/api/auth") ||
      (pathname === "/login" && method === "POST") ||
      (pathname === "/signup" && method === "POST") ||
      (pathname === "/forgot-password" && method === "POST")
    ) {
      rateLimitTier = "auth";
    } else if (pathname.includes("/webhooks/") || pathname.includes("/webhook")) {
      rateLimitTier = "webhook";
    } else if (pathname.startsWith("/api/admin")) {
      rateLimitTier = "admin";
    } else if (
      pathname.includes("/email/test") ||
      pathname.includes("/email/weekly") ||
      pathname.includes("/notifications/email")
    ) {
      rateLimitTier = "email";
    } else if (pathname.startsWith("/api/payments") || pathname.startsWith("/api/billing")) {
      rateLimitTier = "payment";
    }

    if (pathname.startsWith("/api/")) {
      const effectiveTier = method === "GET" ? "api_read" : rateLimitTier;
      const rlKey = createRateLimitKey(request);
      const rlResult = await checkRateLimit(rlKey, effectiveTier);

      if (rlResult.limited) {
        return rateLimitResponse(rlResult.resetAt);
      }

      supabaseResponse.headers.set("X-RateLimit-Remaining", String(rlResult.remaining));
      supabaseResponse.headers.set("X-RateLimit-Reset", String(Math.ceil(rlResult.resetAt / 1000)));
    }

    if (rateLimitTier === "auth" && method === "POST" && !pathname.startsWith("/api/")) {
      const rlKey = createRateLimitKey(request);
      const rlResult = await checkRateLimit(rlKey, "auth");
      if (rlResult.limited) {
        return rateLimitResponse(rlResult.resetAt);
      }
    }
  }

  // ─── Supabase Auth Gate ───
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    console.error("[PROXY] CRITICAL: Supabase env vars not set. Denying access to protected routes.");
    const protectedPaths = ["/dashboard", "/onboarding", "/admin"];
    if (protectedPaths.some((path) => pathname.startsWith(path))) {
      return NextResponse.redirect(new URL("/login", request.url));
    }
    return supabaseResponse;
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const protectedPaths = ["/dashboard", "/onboarding"];
  const adminPaths = ["/admin"];
  const authPaths = ["/login", "/signup", "/forgot-password"];
  const twoFactorPath = "/auth/verify-2fa";

  const isProtected = protectedPaths.some((path) => pathname.startsWith(path));
  const isAdminRoute = adminPaths.some((path) => pathname.startsWith(path));
  const isAuthPage = authPaths.some((path) => pathname.startsWith(path));
  const is2FAVerifyPage = pathname.startsWith(twoFactorPath);

  if ((isProtected || isAdminRoute) && !user) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("redirect", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // 2FA enforcement (server-side, per-session signed cookie, fail-closed)
  // Covers /dashboard, /onboarding, /admin, AND authenticated /api/* routes.
  const isApiRoute = pathname.startsWith("/api/");
  const requiresTwoFactorCheck =
    Boolean(user) &&
    !is2FAVerifyPage &&
    (isProtected || isAdminRoute || (isApiRoute && !isTwoFactorExemptApi(pathname, method)));

  if (requiresTwoFactorCheck) {
    try {
      const { data: account, error: twoFaErr } = await supabase
        .from("accounts")
        .select("totp_enabled")
        .eq("id", user.id)
        .single();

      if (twoFaErr) {
        console.error("[PROXY] 2FA lookup failed (failing closed):", twoFaErr.message);
        if (isApiRoute) {
          return NextResponse.json({ error: "Unable to verify session security state" }, { status: 503 });
        }
        return NextResponse.redirect(new URL("/auth/verify-2fa", request.url));
      }

      if (account?.totp_enabled) {
        const rawCookie = request.cookies.get(TWO_FA_COOKIE_NAME)?.value;
        const sessionFp = await getSessionFingerprint(request.cookies.getAll());
        const sessionVerified = await verifyTwoFactorSessionToken(rawCookie, user.id, sessionFp);

        if (!sessionVerified) {
          if (isApiRoute) {
            return NextResponse.json(
              { error: "Two-factor authentication required for this session", code: "2FA_REQUIRED" },
              { status: 403 }
            );
          }
          const verifyUrl = new URL("/auth/verify-2fa", request.url);
          verifyUrl.searchParams.set("redirectTo", pathname);
          return NextResponse.redirect(verifyUrl);
        }
      }
    } catch (err) {
      console.error("[PROXY] 2FA check threw (failing closed):", err?.message);
      if (isApiRoute) {
        return NextResponse.json({ error: "Unable to verify 2FA session" }, { status: 503 });
      }
      return NextResponse.redirect(new URL("/auth/verify-2fa", request.url));
    }
  }

  // Admin route enforcement
  if (isAdminRoute && user) {
    try {
      const { data: account, error: roleError } = await supabase
        .from("accounts")
        .select("role")
        .eq("id", user.id)
        .single();

      if (roleError || !account || account.role !== "admin") {
        return NextResponse.redirect(new URL("/dashboard", request.url));
      }
    } catch (err) {
      console.error("[PROXY] Admin check failed:", err.message);
      return NextResponse.redirect(new URL("/dashboard", request.url));
    }
  }

  if (isAuthPage && user) {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  if (is2FAVerifyPage && user) {
    try {
      const { data: account } = await supabase
        .from("accounts")
        .select("totp_enabled")
        .eq("id", user.id)
        .single();

      if (!account?.totp_enabled) {
        return NextResponse.redirect(new URL("/dashboard", request.url));
      }

      const rawCookie = request.cookies.get(TWO_FA_COOKIE_NAME)?.value;
      const sessionFp = await getSessionFingerprint(request.cookies.getAll());
      const sessionVerified = await verifyTwoFactorSessionToken(rawCookie, user.id, sessionFp);

      if (sessionVerified) {
        const redirectTo = request.nextUrl.searchParams.get("redirectTo") || "/dashboard";
        if (redirectTo.startsWith("/") && !redirectTo.startsWith("//")) {
          return NextResponse.redirect(new URL(redirectTo, request.url));
        }
        return NextResponse.redirect(new URL("/dashboard", request.url));
      }
    } catch {
      // Remain on 2FA verify page on error (fail-closed)
    }
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
