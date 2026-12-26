/** DELETE /api/knowledge-base/[id] */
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

export async function DELETE(req, { params }) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (role === "agent") {
      return NextResponse.json({ error: "Only owners and admins can delete store knowledge" }, { status: 403 });
    }
    const accountId = effectiveAccountId || user.id;

    const { id } = await params;
    const admin = getAdminClient();

    const { error } = await admin
      .from("knowledge_documents")
      .delete()
      .eq("id", id)
      .eq("account_id", accountId);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ success: true });
  } catch (err) {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
