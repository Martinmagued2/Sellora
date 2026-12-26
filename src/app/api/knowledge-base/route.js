/**
 * Knowledge Base API
 * GET    /api/knowledge-base              — list documents
 * POST   /api/knowledge-base              — create { title, content, source_type? }
 * PATCH  /api/knowledge-base/[id]         — update
 * DELETE /api/knowledge-base/[id]         — delete
 *
 * The AI agent can search these documents to quote policies, manuals,
 * shipping info, etc. that aren't in the FAQ table.
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";
import { generateEmbedding } from "@/lib/ai/rag";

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
    const accountId = effectiveAccountId || user.id;

    const admin = getAdminClient();
    const { data, error } = await admin
      .from("knowledge_documents")
      .select("id, title, source_type, embedding_status, is_active, created_at, updated_at")
      .eq("account_id", accountId)
      .order("created_at", { ascending: false });

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ documents: data || [] });
  } catch (err) {
    console.error("[KB] GET error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId, role } = await resolveEffectiveAccount(user);
    if (role === "agent") {
      return NextResponse.json({ error: "Only owners and admins can manage store knowledge" }, { status: 403 });
    }
    const accountId = effectiveAccountId || user.id;

    const { title, content, source_type = "text" } = await req.json();
    if (!title || !content) {
      return NextResponse.json({ error: "title and content required" }, { status: 400 });
    }

    const admin = getAdminClient();

    // Split content into chunks for retrieval (paragraph-based chunking)
    const chunks = chunkText(content, 500);

    // Generate real semantic embedding when API key is available; graceful keyword fallback otherwise
    let embedding = null;
    let embeddingStatus = "keyword_fallback";
    try {
      embedding = await generateEmbedding(`${title}\n\n${content}`);
      if (Array.isArray(embedding) && embedding.length > 0) {
        embeddingStatus = "embedded";
      }
    } catch {
      embeddingStatus = "keyword_fallback";
    }

    const insertPayload = {
      account_id: accountId,
      title,
      content,
      source_type,
      chunks,
      embedding_status: embeddingStatus,
      ...(embedding ? { embedding } : {}),
    };

    let { data, error } = await admin
      .from("knowledge_documents")
      .insert(insertPayload)
      .select("*")
      .single();

    // Fallback if `embedding` vector column isn't present in this DB instance
    if (error && /column .*embedding.* does not exist|schema cache/i.test(error.message || "")) {
      delete insertPayload.embedding;
      insertPayload.embedding_status = "keyword_fallback";
      const retry = await admin.from("knowledge_documents").insert(insertPayload).select("*").single();
      data = retry.data;
      error = retry.error;
    }

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    return NextResponse.json({ document: data });
  } catch (err) {
    console.error("[KB] POST error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

/** Split text into chunks of approximately maxChars, on paragraph boundaries */
function chunkText(text, maxChars = 500) {
  const paragraphs = text.split(/\n\n+/).filter((p) => p.trim());
  const chunks = [];
  let current = "";

  for (const p of paragraphs) {
    if ((current + p).length > maxChars && current) {
      chunks.push(current.trim());
      current = p;
    } else {
      current = current ? current + "\n\n" + p : p;
    }
  }
  if (current.trim()) chunks.push(current.trim());
  return chunks;
}
