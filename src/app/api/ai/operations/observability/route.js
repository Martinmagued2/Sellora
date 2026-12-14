import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { getConversationTimeline } from "@/lib/ai/observability";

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
 * GET /api/ai/operations/observability
 * Merchant-scoped execution traces, tool execution logs, error feed, and per-conversation timeline.
 */
export async function GET(request) {
  const user = await getAuthUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const accountId = effectiveAccountId || user.id;

    const { searchParams } = new URL(request.url);
    const conversationId = searchParams.get("conversationId");

    if (conversationId) {
      const timeline = await getConversationTimeline({ accountId, conversationId });
      return NextResponse.json({ success: true, conversationId, ...timeline });
    }

    const limit = Math.min(100, Math.max(1, Number(searchParams.get("limit")) || 30));
    const agent = searchParams.get("agent");
    const onlyErrors = searchParams.get("errors") === "true";

    const db = getAdmin();
    let traceQuery = db
      .from("agent_execution_traces")
      .select("*")
      .eq("account_id", accountId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (agent && agent !== "all") traceQuery = traceQuery.eq("agent_name", agent);
    if (onlyErrors) traceQuery = traceQuery.not("error_category", "is", null);

    const [tracesRes, toolsRes] = await Promise.all([
      traceQuery,
      db
        .from("agent_tool_logs")
        .select("*")
        .eq("account_id", accountId)
        .order("created_at", { ascending: false })
        .limit(limit),
    ]);

    return NextResponse.json({
      success: true,
      traces: tracesRes?.data || [],
      toolLogs: toolsRes?.data || [],
    });
  } catch (err) {
    console.error("[AI-OPS-OBSERVABILITY] Error:", err.message);
    return NextResponse.json({ error: "Failed to load observability data" }, { status: 500 });
  }
}
