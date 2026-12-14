import { NextResponse } from "next/server";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { getMerchantAgentAnalytics } from "@/lib/ai/analytics";

/**
 * GET /api/ai/operations/analytics?days=30&agent=all&channel=all
 * Merchant-isolated Agent Performance Analytics backed by `agent_execution_traces`.
 */
export async function GET(request) {
  const user = await getAuthUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const accountId = effectiveAccountId || user.id;

    const { searchParams } = new URL(request.url);
    const days = Math.min(365, Math.max(1, Number(searchParams.get("days")) || 30));
    const agent = searchParams.get("agent") || "all";
    const channel = searchParams.get("channel") || "all";

    const data = await getMerchantAgentAnalytics({ accountId, days, agent, channel });
    return NextResponse.json({ success: true, ...data });
  } catch (err) {
    console.error("[AI-OPS-ANALYTICS] Error:", err.message);
    return NextResponse.json({ error: "Failed to load agent analytics" }, { status: 500 });
  }
}
