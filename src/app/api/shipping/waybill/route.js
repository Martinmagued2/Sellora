/**
 * GET /api/shipping/waybill?orderId=xxx (or orderIds=a,b)
 * Generates a printable packing slip & shipping label using the merchant's real
 * business details and the order's actual carrier tracking number (if assigned).
 * Does NOT fabricate carrier tracking numbers or book couriers automatically.
 */
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getAuthUser } from "@/lib/auth-helper";
import { canAccessAccount } from "@/lib/team-auth";

let _admin = null;
function admin() {
  if (!_admin)
    _admin = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  return _admin;
}

function escapeHtml(val) {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatAddress(raw) {
  if (!raw) return "";
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        return [parsed.street || parsed.address, parsed.city, parsed.governorate || parsed.state, parsed.country]
          .filter(Boolean)
          .join(", ");
      }
    } catch {
      return raw;
    }
    return raw;
  }
  if (typeof raw === "object") {
    return [raw.street || raw.address, raw.city, raw.governorate || raw.state, raw.country]
      .filter(Boolean)
      .join(", ");
  }
  return "";
}

export async function GET(req) {
  try {
    const user = await getAuthUser(req);
    if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const { searchParams } = new URL(req.url);
    const orderIds = searchParams.get("orderIds") || searchParams.get("orderId");
    if (!orderIds) {
      return NextResponse.json({ error: "orderId or orderIds required" }, { status: 400 });
    }

    const ids = orderIds.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 50);
    const db = admin();

    // Fetch orders with real items, tracking, carrier, and account_id
    const { data: orders, error } = await db
      .from("orders")
      .select(`
        id, account_id, order_number, total, currency, status, payment_status,
        payment_method, tracking_number, shipping_carrier, carrier, items,
        shipping_address, notes, created_at,
        customer:customers(name, phone, email)
      `)
      .in("id", ids);

    if (error || !orders || orders.length === 0) {
      return NextResponse.json({ error: "Orders not found" }, { status: 404 });
    }

    // Verify access for every requested order and fetch real sender details
    const accountIds = [...new Set(orders.map((o) => o.account_id).filter(Boolean))];
    for (const acctId of accountIds) {
      const hasAccess = await canAccessAccount(user, acctId);
      if (!hasAccess) {
        return NextResponse.json({ error: "Forbidden" }, { status: 403 });
      }
    }

    const { data: accounts } = await db
      .from("accounts")
      .select("id, business_name, phone, country, billing_address")
      .in("id", accountIds);
    const accountMap = new Map((accounts || []).map((a) => [a.id, a]));

    const labelHTML = orders.map((order, idx) => {
      const sender = accountMap.get(order.account_id) || {};
      const customer = order.customer || {};
      const items = Array.isArray(order.items) ? order.items : [];
      const carrierName = order.shipping_carrier || order.carrier || "Carrier Not Assigned";
      const realTracking = order.tracking_number || null;
      const receiverAddress = formatAddress(order.shipping_address);
      const senderAddress = formatAddress(sender.billing_address) || sender.country || "";
      const isCod = order.payment_method === "cod" || order.payment_status !== "paid";
      const itemsList = items
        .map((it) => {
          const qty = Number(it.quantity ?? it.qty ?? 1);
          return `<div style="display:flex;justify-content:space-between;padding:2px 0;border-bottom:1px dotted #ddd;">
            <span>${escapeHtml(qty)}x ${escapeHtml(it.name || "Item")}</span>
            <span>${escapeHtml(Number(it.price || 0).toFixed(2))} ${escapeHtml(order.currency || "EGP")}</span>
          </div>`;
        })
        .join("");

      return `
      <div class="label" style="
        width: 100mm; min-height: 145mm; padding: 7mm;
        border: 2px solid #000; margin: ${idx > 0 ? "10mm" : "0"} auto;
        font-family: Arial, sans-serif; font-size: 11px; box-sizing: border-box;
        page-break-after: ${idx < orders.length - 1 ? "always" : "auto"};
      ">
        <div style="text-align: center; border-bottom: 2px solid #000; padding-bottom: 6px; margin-bottom: 8px;">
          <div style="font-size: 16px; font-weight: bold;">SHIPPING LABEL &amp; PACKING SLIP</div>
          <div style="font-size: 10px; color: #555;">Order #${escapeHtml(order.order_number || order.id.slice(-8))} • ${escapeHtml(carrierName)}</div>
        </div>

        <div style="border: 1px solid #000; padding: 6px; margin-bottom: 8px; text-align: center; background: #f8f8f8;">
          <div style="font-size: 9px; color: #555; text-transform: uppercase; letter-spacing: 0.5px;">Carrier Tracking Number</div>
          <div style="font-size: 14px; font-weight: bold; font-family: monospace; margin-top: 2px;">
            ${realTracking ? escapeHtml(realTracking) : "Pending Carrier Assignment"}
          </div>
        </div>

        <div style="border: 1px solid #ccc; padding: 6px; margin-bottom: 6px;">
          <div style="font-weight: bold; font-size: 9px; color: #666; margin-bottom: 2px;">FROM (MERCHANT)</div>
          <div style="font-weight: bold;">${escapeHtml(sender.business_name || "Merchant Store")}</div>
          ${sender.phone ? `<div>${escapeHtml(sender.phone)}</div>` : ""}
          ${senderAddress ? `<div>${escapeHtml(senderAddress)}</div>` : ""}
        </div>

        <div style="border: 2px solid #000; padding: 6px; margin-bottom: 6px;">
          <div style="font-weight: bold; font-size: 9px; color: #666; margin-bottom: 2px;">TO (RECIPIENT)</div>
          <div style="font-size: 13px; font-weight: bold;">${escapeHtml(customer.name || "N/A")}</div>
          <div>${escapeHtml(customer.phone || "No phone provided")}</div>
          <div>${escapeHtml(receiverAddress || "Address not provided")}</div>
        </div>

        <div style="border: 1px solid #ccc; padding: 6px; margin-bottom: 6px;">
          <div style="display: flex; justify-content: space-between;">
            <span><strong>Payment:</strong> ${escapeHtml((order.payment_status || "pending").toUpperCase())}</span>
            <span><strong>${isCod ? "Amount Due:" : "Total Paid:"}</strong> ${escapeHtml(order.total)} ${escapeHtml(order.currency || "EGP")}</span>
          </div>
        </div>

        <div style="border: 1px solid #ccc; padding: 6px; margin-bottom: 6px;">
          <div style="font-weight: bold; font-size: 9px; color: #666; margin-bottom: 4px;">ITEMS (${items.length})</div>
          ${itemsList || '<div style="color:#777;">No itemized line items recorded</div>'}
        </div>

        <div style="text-align: center; margin-top: 8px; font-size: 9px; color: #777; border-top: 1px solid #ccc; padding-top: 4px;">
          Printed via Sellora • ${escapeHtml(new Date().toLocaleDateString())}
        </div>
      </div>`;
    }).join("");

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <title>Shipping Labels &amp; Packing Slips</title>
  <style>
    @media print {
      body { margin: 0; }
      @page { size: 100mm 150mm; margin: 0; }
    }
    body { font-family: Arial, sans-serif; }
  </style>
</head>
<body>
  ${labelHTML}
  <script>
    window.onload = function() { window.print(); };
  </script>
</body>
</html>`;

    return new NextResponse(html, {
      headers: { "Content-Type": "text/html; charset=utf-8" },
    });
  } catch (e) {
    console.error("[WAYBILL] error:", e);
    return NextResponse.json({ error: "Failed to generate shipping label" }, { status: 500 });
  }
}
