/** GET/POST /api/flows — list + create automation flows (workspace-scoped) */
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";

let _adminClient = null;
function getAdminClient() {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.SUPABASE_SERVICE_ROLE_KEY
    );
  }
  return _adminClient;
}

export async function GET(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const admin = getAdminClient();
    const { data, error } = await admin
      .from("automation_flows")
      .select("*")
      .eq("account_id", acctId)
      .order("created_at", { ascending: false });

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ flows: data || [] });
  } catch (e) {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;

    const body = await req.json();
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) return NextResponse.json({ error: "Flow name is required" }, { status: 400 });

    const stepsPayload = body.steps ?? body.config ?? [];
    const triggerType = body.trigger_type || body.config?.trigger_type || "keyword";
    const triggerConfig = body.trigger_config || body.config?.trigger_config || {};

    const admin = getAdminClient();
    const { data, error } = await admin
      .from("automation_flows")
      .insert({
        account_id: acctId,
        name: name.slice(0, 120),
        description: typeof body.description === "string" ? body.description.slice(0, 500) : null,
        trigger_type: triggerType,
        trigger_config: triggerConfig,
        steps: stepsPayload,
        is_active: body.is_active !== false,
      })
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ flow: data }, { status: 201 });
  } catch (e) {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
