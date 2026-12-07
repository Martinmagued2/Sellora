/** GET/PATCH/DELETE /api/flows/[id] — workspace-scoped with field allowlist */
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

export async function GET(req, { params }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;
    const { id } = await params;

    const admin = getAdminClient();
    const { data, error } = await admin
      .from("automation_flows")
      .select("*")
      .eq("id", id)
      .eq("account_id", acctId)
      .maybeSingle();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    if (!data) return NextResponse.json({ error: "Flow not found" }, { status: 404 });
    return NextResponse.json({ flow: data });
  } catch {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function PATCH(req, { params }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;
    const { id } = await params;
    const body = await req.json();

    // Strict allowlist prevents mass assignment (e.g. account_id tampering)
    const allowed = {};
    if (typeof body.name === "string" && body.name.trim()) allowed.name = body.name.trim().slice(0, 120);
    if (typeof body.description === "string") allowed.description = body.description.slice(0, 500);
    if (typeof body.trigger_type === "string") allowed.trigger_type = body.trigger_type;
    if (body.trigger_config && typeof body.trigger_config === "object") allowed.trigger_config = body.trigger_config;
    if (body.steps !== undefined) allowed.steps = body.steps;
    else if (body.config !== undefined) allowed.steps = body.config;
    if (typeof body.is_active === "boolean") allowed.is_active = body.is_active;

    if (Object.keys(allowed).length === 0) {
      return NextResponse.json({ error: "No valid fields to update" }, { status: 400 });
    }

    const admin = getAdminClient();
    const { data, error } = await admin
      .from("automation_flows")
      .update(allowed)
      .eq("id", id)
      .eq("account_id", acctId)
      .select("*")
      .single();

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ flow: data });
  } catch {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function DELETE(req, { params }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    const acctId = effectiveAccountId || user.id;
    const { id } = await params;

    const admin = getAdminClient();
    const { error } = await admin
      .from("automation_flows")
      .delete()
      .eq("id", id)
      .eq("account_id", acctId);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
