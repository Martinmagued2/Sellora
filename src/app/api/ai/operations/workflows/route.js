import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import {
  DEFAULT_PROACTIVE_WORKFLOWS,
  generateProactiveMessage,
} from "@/lib/ai/proactive-workflows";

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
 * GET /api/ai/operations/workflows
 * Returns merchant's proactive workflow configurations (seeded with safe defaults) + recent execution history.
 */
export async function GET(request) {
  const user = await getAuthUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const accountId = effectiveAccountId || user.id;
    const db = getAdmin();

    const [wfRes, runsRes] = await Promise.all([
      db.from("proactive_workflows").select("*").eq("account_id", accountId).order("workflow_type"),
      db
        .from("proactive_workflow_runs")
        .select("*")
        .eq("account_id", accountId)
        .order("created_at", { ascending: false })
        .limit(40),
    ]);

    const existing = wfRes?.data || [];
    const byType = new Map(existing.map((w) => [w.workflow_type, w]));
    const workflows = DEFAULT_PROACTIVE_WORKFLOWS.map((def) => byType.get(def.workflow_type) || { ...def, account_id: accountId });

    return NextResponse.json({
      success: true,
      workflows,
      runs: runsRes?.data || [],
    });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

/**
 * PATCH /api/ai/operations/workflows
 * Update or toggle a proactive workflow (enable, pause, delay, cooldown, quiet hours, consent, template).
 */
export async function PATCH(request) {
  const user = await getAuthUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const accountId = effectiveAccountId || user.id;
    const body = await request.json();

    const validTypes = ["abandoned_purchase", "unresolved_support", "sales_opportunity"];
    if (!validTypes.includes(body.workflow_type)) {
      return NextResponse.json({ error: "Invalid workflow_type" }, { status: 400 });
    }

    const def = DEFAULT_PROACTIVE_WORKFLOWS.find((w) => w.workflow_type === body.workflow_type);
    const upsertPayload = {
      account_id: accountId,
      workflow_type: body.workflow_type,
      name: body.name || def.name,
      is_enabled: body.is_enabled !== undefined ? Boolean(body.is_enabled) : def.is_enabled,
      is_paused: body.is_paused !== undefined ? Boolean(body.is_paused) : def.is_paused,
      inactivity_minutes: Math.max(5, Math.min(10080, Number(body.inactivity_minutes) || def.inactivity_minutes)),
      cooldown_hours: Math.max(1, Math.min(720, Number(body.cooldown_hours) || def.cooldown_hours)),
      max_attempts: Math.max(1, Math.min(5, Number(body.max_attempts) || def.max_attempts)),
      quiet_hours_start: Math.max(0, Math.min(23, Number(body.quiet_hours_start ?? def.quiet_hours_start))),
      quiet_hours_end: Math.max(0, Math.min(23, Number(body.quiet_hours_end ?? def.quiet_hours_end))),
      timezone: body.timezone || def.timezone,
      require_marketing_consent:
        body.require_marketing_consent !== undefined
          ? Boolean(body.require_marketing_consent)
          : def.require_marketing_consent,
      message_template: body.message_template ?? null,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await getAdmin()
      .from("proactive_workflows")
      .upsert(upsertPayload, { onConflict: "account_id,workflow_type" })
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true, workflow: data });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

/**
 * POST /api/ai/operations/workflows — Preview a contextual generated message without sending.
 */
export async function POST(request) {
  const user = await getAuthUser(request);
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  try {
    const body = await request.json();
    const preview = generateProactiveMessage({
      workflowType: body.workflow_type || "abandoned_purchase",
      businessName: body.business_name || "Your Store",
      customerName: body.customer_name || "Ahmed",
      productNames: body.product_names || ["Linen Shirt (Black / M)"],
      language: body.language || "en",
      customTemplate: body.message_template || null,
    });
    return NextResponse.json({ success: true, preview });
  } catch (err) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
