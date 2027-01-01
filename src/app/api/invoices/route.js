/**
 * GET  /api/invoices — list invoices
 * POST /api/invoices — create invoice (generates sequential invoice number + PDF)
 *
 * Invoice number format: INV-{YYYY}-{000001}
 */

import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { jsPDF } from "jspdf";
import { getAuthUser } from "@/lib/auth-helper";
import { resolveEffectiveAccount } from "@/lib/team-auth";

let _admin = null;
function admin() {
  if (!_admin) _admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return _admin;
}

function generateInvoiceNumber(existing) {
  const year = new Date().getFullYear();
  const count = (existing || 0) + 1;
  return `INV-${year}-${String(count).padStart(6, "0")}`;
}

export async function GET(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) return NextResponse.json({ error: "No account found" }, { status: 404 });

    const db = admin();
    const { data: invoices, error } = await db
      .from("invoices")
      .select("*")
      .eq("account_id", effectiveAccountId)
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) return NextResponse.json({ error: error.message }, { status: 500 });

    return NextResponse.json({ invoices: invoices || [] });
  } catch (e) {
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

export async function POST(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { effectiveAccountId } = await resolveEffectiveAccount(user);
    if (!effectiveAccountId) return NextResponse.json({ error: "No account found" }, { status: 404 });

    const body = await req.json();
    const db = admin();

    // Generate sequential invoice number
    const { count } = await db
      .from("invoices")
      .select("*", { count: "exact", head: true })
      .eq("account_id", effectiveAccountId);

    const invoiceNumber = generateInvoiceNumber(count || 0);

    // Calculate totals
    const items = body.items || [];
    const subtotal = items.reduce((sum, item) => sum + (item.price * item.quantity || 0), 0);
    const tax = body.tax || 0;
    const discount = body.discount || 0;
    const total = subtotal + tax - discount;

    // Fetch account for business name
    const { data: account } = await db
      .from("accounts")
      .select("business_name, email, country, currency")
      .eq("id", effectiveAccountId)
      .maybeSingle();

    // Generate PDF
    const pdfBuffer = generateInvoicePDF({
      invoiceNumber,
      businessName: account?.business_name || "Store",
      businessEmail: account?.email,
      customerName: body.customer_name || "Customer",
      customerEmail: body.customer_email,
      customerPhone: body.customer_phone,
      items,
      subtotal,
      tax,
      discount,
      total,
      currency: account?.currency || body.currency || "EGP",
      dueDate: body.due_date,
      notes: body.notes,
      createdAt: new Date().toISOString(),
    });

    // Upload PDF to storage
    const fileName = `invoices/${effectiveAccountId}/${invoiceNumber}.pdf`;
    const { error: uploadErr } = await db.storage
      .from("invoices")
      .upload(fileName, pdfBuffer, { contentType: "application/pdf", upsert: true });

    let pdfUrl = null;
    if (!uploadErr) {
      const { data: urlData } = db.storage.from("invoices").getPublicUrl(fileName);
      pdfUrl = urlData?.publicUrl;
    }

    // Insert invoice record
    const { data: invoice, error: insertErr } = await db
      .from("invoices")
      .insert({
        account_id: effectiveAccountId,
        invoice_number: invoiceNumber,
        order_id: body.order_id || null,
        customer_id: body.customer_id || null,
        customer_name: body.customer_name,
        customer_email: body.customer_email,
        customer_phone: body.customer_phone,
        items,
        subtotal,
        tax,
        discount,
        total,
        currency: account?.currency || body.currency || "EGP",
        status: "pending",
        due_date: body.due_date || null,
        pdf_url: pdfUrl,
        notes: body.notes || null,
      })
      .select()
      .single();

    if (insertErr) return NextResponse.json({ error: insertErr.message }, { status: 500 });

    return NextResponse.json({ invoice, pdf_url: pdfUrl });
  } catch (e) {
    console.error("[INVOICES] POST error:", e.message);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}

/**
 * Generate a valid, standards-compliant PDF invoice using jsPDF.
 */
function generateInvoicePDF(data) {
  const {
    invoiceNumber,
    businessName,
    businessEmail,
    customerName,
    customerEmail,
    customerPhone,
    items,
    subtotal,
    tax,
    discount,
    total,
    currency,
    dueDate,
    notes,
    createdAt,
  } = data;

  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const dateStr = new Date(createdAt).toLocaleDateString("en-US");
  const dueStr = dueDate ? new Date(dueDate).toLocaleDateString("en-US") : "Upon Receipt";

  let y = 56;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(22);
  doc.text("INVOICE", 48, y);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(10);
  doc.text(`Invoice #: ${invoiceNumber}`, 400, y - 6);
  doc.text(`Date: ${dateStr}`, 400, y + 8);
  doc.text(`Due: ${dueStr}`, 400, y + 22);

  y += 42;
  doc.setDrawColor(210);
  doc.line(48, y, 548, y);
  y += 22;

  doc.setFont("helvetica", "bold");
  doc.text("FROM", 48, y);
  doc.text("BILL TO", 310, y);
  y += 14;

  doc.setFont("helvetica", "normal");
  doc.text(String(businessName || "Store"), 48, y);
  doc.text(String(customerName || "Customer"), 310, y);
  y += 14;
  if (businessEmail) doc.text(String(businessEmail), 48, y);
  if (customerEmail) doc.text(String(customerEmail), 310, y);
  if (customerPhone) {
    y += 14;
    doc.text(String(customerPhone), 310, y);
  }

  y += 28;
  doc.setFillColor(244, 245, 248);
  doc.rect(48, y - 12, 500, 20, "F");
  doc.setFont("helvetica", "bold");
  doc.text("Item", 56, y + 2);
  doc.text("Qty", 350, y + 2);
  doc.text("Unit Price", 400, y + 2);
  doc.text("Amount", 480, y + 2);

  y += 22;
  doc.setFont("helvetica", "normal");
  for (const item of items) {
    const qty = Number(item.quantity ?? item.qty ?? 1);
    const price = Number(item.price || 0);
    const lineTotal = price * qty;
    doc.text(String(item.name || "Item").slice(0, 48), 56, y);
    doc.text(String(qty), 350, y);
    doc.text(`${price.toFixed(2)}`, 400, y);
    doc.text(`${lineTotal.toFixed(2)} ${currency}`, 480, y);
    y += 18;
    if (y > 720) {
      doc.addPage();
      y = 56;
    }
  }

  y += 12;
  doc.line(340, y, 548, y);
  y += 18;
  doc.text(`Subtotal:`, 360, y);
  doc.text(`${subtotal.toFixed(2)} ${currency}`, 460, y);
  if (tax > 0) {
    y += 16;
    doc.text(`Tax:`, 360, y);
    doc.text(`${tax.toFixed(2)} ${currency}`, 460, y);
  }
  if (discount > 0) {
    y += 16;
    doc.text(`Discount:`, 360, y);
    doc.text(`-${discount.toFixed(2)} ${currency}`, 460, y);
  }
  y += 20;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text(`Total:`, 360, y);
  doc.text(`${total.toFixed(2)} ${currency}`, 460, y);

  if (notes) {
    y += 34;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    const noteLines = doc.splitTextToSize(`Notes: ${String(notes)}`, 500);
    doc.text(noteLines, 48, y);
  }

  const arrayBuffer = doc.output("arraybuffer");
  return Buffer.from(arrayBuffer);
}
