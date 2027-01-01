import { NextResponse } from "next/server";

/**
 * SAML SSO is currently disabled until full cryptographic XML signature verification
 * and Supabase Enterprise SAML session issuance are configured.
 */
export async function GET() {
  return NextResponse.json(
    {
      error: "SAML SSO is not enabled on this deployment. Please sign in with email and password.",
      code: "SAML_NOT_IMPLEMENTED",
    },
    { status: 501 }
  );
}

export async function POST() {
  return NextResponse.json(
    {
      error: "SAML SSO is not enabled on this deployment.",
      code: "SAML_NOT_IMPLEMENTED",
    },
    { status: 501 }
  );
}
