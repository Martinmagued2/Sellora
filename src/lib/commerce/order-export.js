/**
 * Order CSV Exporter (Standard, Bosta, Mylerz) & Printable Invoice / Packing Slip Builder
 *
 * - Neutralizes CSV formula injection (leading =, +, -, @)
 * - Prepends UTF-8 BOM (\uFEFF) so Arabic names and Egyptian addresses open cleanly in Excel
 * - Generates clean, zero-dependency printable A4/thermal invoice HTML for single or bulk orders
 */

import { detectEgyptShippingZone } from "./shipping-zones";

function escapeCsvCell(value) {
  let str = value === null || value === undefined ? "" : String(value);
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    str = `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function summarizeItems(order) {
  const items = Array.isArray(order?.items) ? order.items : [];
  return items
    .map((i) => `${i.quantity ?? i.qty ?? 1}x ${i.name || "Item"}${i.variant ? ` (${i.variant})` : ""}`)
    .join(" | ");
}

function getCodAmount(order) {
  const isPaid = String(order?.payment_status || "").toLowerCase() === "paid";
  if (isPaid) return 0;
  return Number(order?.total || 0);
}

/**
 * Generate a UTF-8 BOM CSV string in Standard, Bosta, or Mylerz upload format.
 */
export function generateOrdersCsv(orders = [], format = "standard") {
  const rows = [];
  const safeOrders = Array.isArray(orders) ? orders : [];

  if (format === "bosta") {
    rows.push([
      "Receiver Full Name",
      "Receiver Phone",
      "City / Governorate",
      "First Line Address",
      "COD Amount",
      "Package Description",
      "Business Reference",
      "Allow To Open Package",
      "Notes",
    ]);
    for (const o of safeOrders) {
      const zone = detectEgyptShippingZone(o.shipping_address || "");
      rows.push([
        o.customer?.name || "Customer",
        o.customer?.phone || "",
        zone?.label || o.shipping_zone || "Cairo",
        o.shipping_address || "",
        getCodAmount(o),
        summarizeItems(o),
        o.order_number || o.id,
        "YES",
        o.notes || "",
      ]);
    }
  } else if (format === "mylerz") {
    rows.push([
      "Reference Number",
      "Customer Name",
      "Mobile No",
      "Governorate",
      "Street Address",
      "COD Value",
      "Payment Type",
      "Package Description",
      "Notes",
    ]);
    for (const o of safeOrders) {
      const zone = detectEgyptShippingZone(o.shipping_address || "");
      const codVal = getCodAmount(o);
      rows.push([
        o.order_number || o.id,
        o.customer?.name || "Customer",
        o.customer?.phone || "",
        zone?.label || o.shipping_zone || "Cairo",
        o.shipping_address || "",
        codVal,
        codVal > 0 ? "COD" : "PP",
        summarizeItems(o),
        o.notes || "",
      ]);
    }
  } else {
    rows.push([
      "Order Number",
      "Date",
      "Customer Name",
      "Phone",
      "Items",
      "Total",
      "Currency",
      "Status",
      "Payment Method",
      "Payment Status",
      "COD Risk",
      "Channel",
      "Shipping Address",
      "Tracking Number",
      "Notes",
    ]);
    for (const o of safeOrders) {
      rows.push([
        o.order_number || o.id,
        o.created_at ? new Date(o.created_at).toISOString().slice(0, 10) : "",
        o.customer?.name || "Customer",
        o.customer?.phone || "",
        summarizeItems(o),
        o.total ?? 0,
        o.currency || "EGP",
        o.status || "pending",
        o.payment_method || "cod",
        o.payment_status || "pending",
        o.cod_risk_level || "low",
        o.channel || "manual",
        o.shipping_address || "",
        o.tracking_number || "",
        o.notes || "",
      ]);
    }
  }

  const csvBody = rows.map((r) => r.map(escapeCsvCell).join(",")).join("\r\n");
  return `\uFEFF${csvBody}`;
}

/**
 * Build a clean, self-contained printable invoice / packing-slip HTML document
 * for one or multiple orders.
 */
export function buildPrintableInvoiceHtml(orders = [], business = {}) {
  const safeOrders = Array.isArray(orders) ? orders : [orders].filter(Boolean);
  const storeName = escapeHtml(business?.business_name || "Sellora Store");
  const storePhone = escapeHtml(business?.phone || "");

  const cards = safeOrders
    .map((order) => {
      const items = Array.isArray(order.items) ? order.items : [];
      const currency = escapeHtml(order.currency || "EGP");
      const codDue = getCodAmount(order);
      const itemRows = items
        .map((item) => {
          const qty = Number(item.quantity ?? item.qty ?? 1);
          const price = Number(item.price || 0);
          return `<tr>
            <td>${escapeHtml(item.name || "Item")}${item.variant ? ` <span class="muted">(${escapeHtml(item.variant)})</span>` : ""}</td>
            <td class="num">${qty}</td>
            <td class="num">${price.toLocaleString()} ${currency}</td>
            <td class="num">${(qty * price).toLocaleString()} ${currency}</td>
          </tr>`;
        })
        .join("");

      return `<section class="invoice-card">
        <div class="inv-head">
          <div>
            <div class="brand">${storeName}</div>
            ${storePhone ? `<div class="muted">${storePhone}</div>` : ""}
          </div>
          <div class="inv-meta">
            <div class="order-num">${escapeHtml(order.order_number || order.id)}</div>
            <div class="muted">${order.created_at ? escapeHtml(new Date(order.created_at).toLocaleDateString("en-GB")) : ""}</div>
            <span class="pill ${codDue > 0 ? "pill-cod" : "pill-paid"}">
              ${codDue > 0 ? `COD COLLECT: ${codDue.toLocaleString()} ${currency}` : "PREPAID / PAID"}
            </span>
          </div>
        </div>
        <div class="cust-grid">
          <div>
            <div class="label">SHIP TO</div>
            <div class="strong">${escapeHtml(order.customer?.name || "Customer")}</div>
            <div>${escapeHtml(order.customer?.phone || "No phone")}</div>
            <div>${escapeHtml(order.shipping_address || "No shipping address")}</div>
          </div>
          <div>
            <div class="label">ORDER DETAILS</div>
            <div>Channel: <strong>${escapeHtml(order.channel || "manual")}</strong></div>
            <div>Payment: <strong>${escapeHtml(order.payment_method || "cod")}</strong> (${escapeHtml(order.payment_status || "pending")})</div>
            ${order.tracking_number ? `<div>Tracking: <strong>${escapeHtml(order.tracking_number)}</strong></div>` : ""}
          </div>
        </div>
        <table>
          <thead>
            <tr><th>Item</th><th class="num">Qty</th><th class="num">Price</th><th class="num">Subtotal</th></tr>
          </thead>
          <tbody>${itemRows}</tbody>
        </table>
        <div class="totals">
          ${Number(order.shipping_cost || 0) > 0 ? `<div>Shipping: ${Number(order.shipping_cost).toLocaleString()} ${currency}</div>` : ""}
          <div class="grand">Total: ${Number(order.total || 0).toLocaleString()} ${currency}</div>
        </div>
        ${order.notes ? `<div class="notes"><strong>Notes:</strong> ${escapeHtml(order.notes)}</div>` : ""}
      </section>`;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Invoices — ${storeName}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111827; background: #fff; margin: 0; padding: 20px; }
    .invoice-card { border: 1px solid #d1d5db; border-radius: 10px; padding: 20px; margin-bottom: 24px; page-break-after: always; }
    .invoice-card:last-child { page-break-after: auto; }
    .inv-head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #111827; padding-bottom: 12px; margin-bottom: 14px; }
    .brand { font-size: 20px; font-weight: 800; }
    .inv-meta { text-align: right; }
    .order-num { font-size: 16px; font-weight: 700; }
    .muted { color: #6b7280; font-size: 12px; }
    .pill { display: inline-block; margin-top: 6px; padding: 4px 10px; border-radius: 6px; font-size: 11px; font-weight: 700; }
    .pill-cod { background: #fef3c7; color: #92400e; border: 1px solid #f59e0b; }
    .pill-paid { background: #dcfce7; color: #166534; border: 1px solid #22c55e; }
    .cust-grid { display: grid; grid-template-columns: 1.4fr 1fr; gap: 16px; margin-bottom: 16px; font-size: 13px; }
    .label { font-size: 10px; font-weight: 700; letter-spacing: 0.08em; color: #6b7280; margin-bottom: 4px; }
    .strong { font-weight: 700; font-size: 14px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; margin-bottom: 14px; }
    th, td { padding: 8px 6px; border-bottom: 1px solid #e5e7eb; text-align: left; }
    th { background: #f9fafb; font-size: 11px; text-transform: uppercase; letter-spacing: 0.05em; }
    .num { text-align: right; }
    .totals { text-align: right; font-size: 13px; }
    .grand { font-size: 17px; font-weight: 800; margin-top: 4px; }
    .notes { margin-top: 12px; padding: 10px; background: #f9fafb; border-radius: 6px; font-size: 12px; }
    @media print { body { padding: 0; } .invoice-card { border: 1px solid #9ca3af; margin-bottom: 0; } }
  </style>
</head>
<body>
  ${cards}
  <script>window.onload = function () { window.print(); };</script>
</body>
</html>`;
}
