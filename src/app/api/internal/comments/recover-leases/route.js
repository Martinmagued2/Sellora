/**
 * POST /api/internal/comments/recover-leases
 *
 * External scheduler endpoint designed for cron-job.org (NOT Vercel Cron).
 * - Authenticates strictly via `Authorization: Bearer ${CRON_COMMENTS_SECRET}`
 *   with constant-time `crypto.timingSafeEqual` comparison.
 * - Never accepts secrets in URL query parameters.
 * - Atomically transitions expired `sending` private-reply leases to
 *   `reconciliation_required` (NEVER back to `not_sent`) in bounded batches.
 */

import { NextResponse } from "next/server";
import { recoverExpiredPrivateReplyLeases } from "@/lib/channels/comment-processor";
import { verifyCronSecretHeader } from "@/lib/cron-auth";

export async function POST(request) {
  const expected = process.env.CRON_COMMENTS_SECRET || "";
  const authHeader = request.headers.get("authorization") || "";

  if (!verifyCronSecretHeader(authHeader, expected)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const result = await recoverExpiredPrivateReplyLeases({ limit: 100 });
    return NextResponse.json({
      ok: true,
      recovered: result.recovered || 0,
      executedAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("[CRON-RECOVER-LEASES] Error:", err.message);
    return NextResponse.json({ error: "Lease recovery failed" }, { status: 500 });
  }
}
