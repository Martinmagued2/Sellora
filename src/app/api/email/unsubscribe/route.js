/**
 * GET /api/email/unsubscribe?token=...
 *
 * One-click unsubscribe (List-Unsubscribe-Post: One-Click).
 * Marks the recipient as unsubscribed in email_unsubscribes.
 * Renders a simple HTML confirmation page.
 *
 * POST requests (from Resend's one-click webhook) are also accepted.
 */
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import crypto from "crypto";
import { getAuthUser } from "@/lib/auth-helper";

let _admin = null;
function getAdmin() {
  if (!_admin)
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  return _admin;
}

function verifyResendSignature(rawBody, req) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return false;
  const svixId = req.headers.get("svix-id");
  const svixTimestamp = req.headers.get("svix-timestamp");
  const svixSignature = req.headers.get("svix-signature");
  if (!svixId || !svixTimestamp || !svixSignature) return false;

  const ts = parseInt(svixTimestamp, 10);
  if (!Number.isFinite(ts) || Math.abs(Math.floor(Date.now() / 1000) - ts) > 300) {
    return false;
  }

  const secretBytes = secret.startsWith("whsec_")
    ? Buffer.from(secret.slice(6), "base64")
    : Buffer.from(secret, "utf8");
  const signedContent = `${svixId}.${svixTimestamp}.${rawBody}`;
  const expected = crypto
    .createHmac("sha256", secretBytes)
    .update(signedContent)
    .digest("base64");

  const signatures = svixSignature.split(" ").map((s) => s.replace(/^v1,/, "").trim());
  return signatures.some((sig) => {
    try {
      const a = Buffer.from(sig);
      const b = Buffer.from(expected);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    } catch {
      return false;
    }
  });
}

const CONFIRMATION_HTML = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Unsubscribed — Sellora</title>
  <style>
    body { margin:0; padding:0; background:#0f0a1f; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; min-height:100vh; display:flex; align-items:center; justify-content:center; }
    .card { background:#fff; max-width:480px; width:90%; padding:48px 40px; border-radius:16px; text-align:center; }
    .icon { width:64px; height:64px; border-radius:50%; background:rgba(108,92,231,0.1); margin:0 auto 20px; display:flex; align-items:center; justify-content:center; font-size:32px; }
    h1 { font-size:24px; font-weight:800; color:#0f0a1f; margin:0 0 12px; }
    p { color:#6b7280; font-size:15px; line-height:1.6; margin:0 0 24px; }
    a { display:inline-block; padding:12px 24px; background:#6C5CE7; color:#fff; text-decoration:none; border-radius:8px; font-weight:600; font-size:14px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">✓</div>
    <h1>You're unsubscribed</h1>
    <p>You will no longer receive these emails from Sellora. This may take up to 24 hours to take full effect.</p>
    <a href="https://www.sellorachat.com">Visit Sellora</a>
  </div>
</body>
</html>
`;

export async function GET(req) {
  const url = new URL(req.url);
  const token = url.searchParams.get("token");
  if (!token) {
    return new NextResponse("Missing token", { status: 400 });
  }

  const admin = getAdmin();
  if (!admin) {
    return new NextResponse("Service unavailable", { status: 503 });
  }

  // Update the unsubscribe row to mark it confirmed
  const { error } = await admin
    .from("email_unsubscribes")
    .update({ reason: "user_clicked", created_at: new Date().toISOString() })
    .eq("token", token)
    .select("email, template_type")
    .maybeSingle();

  if (error) {
    console.error("[UNSUBSCRIBE] error:", error.message);
  }

  // Even if not found (already unsubscribed or invalid token), show confirmation
  return new NextResponse(CONFIRMATION_HTML, {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
}

export async function POST(req) {
  // One-click unsubscribe (RFC 8058) or verified Resend webhook.
  // SECURITY: Require either a valid per-email token, a signed Resend/Svix webhook,
  // or an authenticated session matching the target email.
  try {
    const url = new URL(req.url);
    const rawBody = await req.text();
    let body = {};
    try {
      body = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      // RFC 8058 List-Unsubscribe-Post sends form-encoded "List-Unsubscribe=One-Click"
      body = {};
    }

    const token = url.searchParams.get("token") || body.token || null;
    const admin = getAdmin();
    if (!admin) {
      return NextResponse.json({ error: "Service unavailable" }, { status: 503 });
    }

    // Path 1: Token-authenticated RFC 8058 one-click unsubscribe
    if (token && typeof token === "string") {
      const { data: existing } = await admin
        .from("email_unsubscribes")
        .update({ reason: "one_click", created_at: new Date().toISOString() })
        .eq("token", token)
        .select("id")
        .maybeSingle();

      if (!existing) {
        return NextResponse.json({ error: "Invalid unsubscribe token" }, { status: 401 });
      }
      return NextResponse.json({ success: true });
    }

    const email = (body.email || body.data?.to?.[0] || body.recipient || body.To || "")
      .toString()
      .trim()
      .toLowerCase();
    const eventType = body.type || body.event;

    if (!email) {
      return NextResponse.json({ error: "Missing token or email" }, { status: 400 });
    }

    // Path 2: Signed Resend webhook
    const isSignedWebhook = verifyResendSignature(rawBody, req);

    // Path 3: Authenticated user unsubscribing their own email
    let isSelfAuth = false;
    if (!isSignedWebhook) {
      const user = await getAuthUser(req);
      isSelfAuth = Boolean(user?.email && user.email.toLowerCase() === email);
    }

    if (!isSignedWebhook && !isSelfAuth) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const isComplaint = isSignedWebhook && eventType === "email.complained";
    await admin.from("email_unsubscribes").upsert(
      {
        email,
        template_type: "all",
        reason: isComplaint ? "complaint" : "one_click",
        token: crypto.randomBytes(24).toString("hex"),
      },
      { onConflict: "email,account_id,template_type" }
    );

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error("[UNSUBSCRIBE POST]", e);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
