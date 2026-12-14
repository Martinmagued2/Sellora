import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { getAdminSystemObservability } from "@/lib/ai/observability";
import crypto from "crypto";

let _admin = null;
function getAdmin() {
  if (!_admin) {
    _admin = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _admin;
}

/**
 * GET /api/admin/ai-observability?days=7
 * Strictly authorized administrator endpoint for cross-system AI health,
 * provider reliability, tool failure rates, latency percentiles, and errors.
 */
export async function GET(request) {
  let isAuthorizedAdmin = false;
  let adminUserId = null;

  // 1. Check x-admin-key header (timing-safe)
  const adminKey = request.headers.get("x-admin-key");
  if (adminKey && process.env.ADMIN_SECRET_KEY) {
    const a = Buffer.from(adminKey, "utf8");
    const b = Buffer.from(process.env.ADMIN_SECRET_KEY, "utf8");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      isAuthorizedAdmin = true;
    }
  }

  // 2. Otherwise verify authenticated user has role === 'admin' or 'super_admin'
  if (!isAuthorizedAdmin) {
    const user = await getAuthUser(request);
    if (!user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    adminUserId = user.id;
    const { data: acct } = await getAdmin()
      .from("accounts")
      .select("role")
      .eq("id", user.id)
      .maybeSingle();

    if (acct && ["admin", "super_admin"].includes(acct.role)) {
      isAuthorizedAdmin = true;
    }
  }

  if (!isAuthorizedAdmin) {
    return NextResponse.json({ error: "Forbidden — administrator access required" }, { status: 403 });
  }

  try {
    const { searchParams } = new URL(request.url);
    const days = Math.min(90, Math.max(1, Number(searchParams.get("days")) || 7));

    // Audit administrator access
    if (adminUserId) {
      try {
        await getAdmin().from("audit_logs").insert({
          account_id: adminUserId,
          user_id: adminUserId,
          action: "admin.ai_observability.viewed",
          resource_type: "ai_observability",
          metadata: { days },
        });
      } catch {
        // Non-blocking audit log
      }
    }

    const summary = await getAdminSystemObservability({ days });
    return NextResponse.json({ success: true, ...summary });
  } catch (err) {
    console.error("[ADMIN-AI-OBSERVABILITY] Error:", err.message);
    return NextResponse.json({ error: "Failed to load admin AI observability" }, { status: 500 });
  }
}
