import { NextResponse } from "next/server";
import { verifyAdmin } from "@/lib/admin-auth";

/**
 * GET /api/auth/2fa/diagnose
 * Disabled in production. Never exposes TOTP secrets or computed TOTP codes.
 */
export async function GET(request) {
  if (process.env.NODE_ENV === "production") {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const adminCheck = await verifyAdmin(request);
  if (!adminCheck?.isAdmin) {
    return NextResponse.json({ error: "Admin authentication required" }, { status: 403 });
  }

  return NextResponse.json({
    ok: true,
    serverTime: new Date().toISOString(),
    note: "TOTP diagnostic codes are never returned over HTTP.",
  });
}
