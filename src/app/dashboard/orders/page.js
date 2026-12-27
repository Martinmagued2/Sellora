"use client";

import { useState, useEffect, useCallback } from "react";
import { createPortal } from "react-dom";
import { ShoppingBag, Search, Eye, X, Package, MapPin, CreditCard, StickyNote, Link2, Loader2, Truck, Star, Plus, RotateCcw, CheckCircle2, XCircle, AlertTriangle, FileImage, Download, Printer, ShieldAlert } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useCurrentStore } from "@/lib/store-context";
import { useEffectiveAccount } from "@/lib/account-context";
import { useToast } from "../components/ToastProvider";
import { useConfirm } from "../components/ConfirmProvider";
import { PageSkeleton } from "@/components/SkeletonLoader";
import StatusPipeline from "../components/StatusPipeline";
import EmptyState from "../components/EmptyState";
import { generateOrdersCsv, buildPrintableInvoiceHtml } from "@/lib/commerce/order-export";

const statusColors = {
  pending: "pending", confirmed: "confirmed", processing: "confirmed", shipped: "active",
  delivered: "delivered", cancelled: "cancelled", returned: "cancelled",
};

const channelLabels = {
  whatsapp: { emoji: "📱", label: "WhatsApp" },
  instagram: { emoji: "📸", label: "Instagram" },
  facebook: { emoji: "💬", label: "Facebook" },
  manual: { emoji: "✏️", label: "Manual" },
};

export default function OrdersPage() {
  const [orders, setOrders] = useState([]);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [viewOrder, setViewOrder] = useState(null);
  const [generatingLink, setGeneratingLink] = useState(null); // order ID being generated
  const [sendingReview, setSendingReview] = useState(null); // order ID being sent review request
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [catalogProducts, setCatalogProducts] = useState([]);
  const [creatingOrder, setCreatingOrder] = useState(false);
  const [newOrderForm, setNewOrderForm] = useState({
    customer_name: "",
    customer_phone: "",
    product_id: "",
    quantity: 1,
    payment_method: "cod",
    shipping_address: "",
    notes: "",
  });
  const [trackingDraft, setTrackingDraft] = useState("");
  const [updatingOrder, setUpdatingOrder] = useState(false);

  const { currentStoreId } = useCurrentStore();
  const { effectiveAccountId } = useEffectiveAccount();
  const toast = useToast();
  const confirmAction = useConfirm();

  const supabase = createClient();

  const fetchOrders = useCallback(async () => {
    setLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }

    const accId = effectiveAccountId || user.id;
    let query = supabase
      .from("orders")
      .select("*, customer:customers(id, name, phone, is_blacklisted, blacklist_reason)")
      .eq("account_id", accId)
      .order("created_at", { ascending: false });

    if (filter === "pending_verification") {
      query = query.eq("payment_status", "pending_verification");
    } else if (filter !== "all") {
      query = query.eq("status", filter);
    }
    if (search) query = query.ilike("order_number", `%${search}%`);
    if (currentStoreId) query = query.or(`store_id.eq.${currentStoreId},store_id.is.null`);

    const { data, error } = await query;
    if (!error) setOrders(data || []);
    setLoading(false);
  }, [filter, search, currentStoreId, effectiveAccountId, supabase]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.resolve();
      if (!cancelled) await fetchOrders();
    })();
    return () => { cancelled = true; };
  }, [fetchOrders]);

  const updateStatus = async (id, newStatus) => {
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return;
    // Route through the auto-update API so loyalty points + WhatsApp
    // notifications are triggered when the order is marked as "delivered".
    try {
      const res = await fetch("/api/orders/auto-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId: id, newStatus }),
      });
      if (!res.ok) throw new Error("Auto-update failed");
      const data = await res.json();
      // Show a toast when loyalty points are awarded for a delivery
      if (newStatus === "delivered" && data?.loyalty?.awarded) {
        const pts = data.loyalty.points;
        const upgraded = data.loyalty.tierUpgraded;
        const newTier = data.loyalty.newTier;
        toast.success(
          `Order marked as delivered. +${pts} loyalty pts awarded!${
            upgraded && newTier ? ` 🎉 Customer upgraded to ${newTier} tier!` : ""
          }`
        );
      }
    } catch (e) {
      // Fallback to a direct update if the auto-update route fails
      await supabase.from("orders").update({ status: newStatus }).eq("id", id).eq("account_id", effectiveAccountId || user.id);
    }
    fetchOrders();
  };

  const generatePaymentLink = async (orderId) => {
    setGeneratingLink(orderId);
    try {
      const checkoutUrl = `${window.location.origin}/checkout/${orderId}`;
      await navigator.clipboard.writeText(checkoutUrl);
      toast.success("InstaPay / COD checkout link copied to clipboard!");
    } catch (err) {
      toast.error("Failed to copy checkout link: " + err.message);
    }
    setGeneratingLink(null);
  };

  const sendReviewRequest = async (orderId) => {
    setSendingReview(orderId);
    try {
      // Build the review URL — customer's first product in the order
      const APP_URL = window.location.origin;
      const firstItem = (viewOrder?.items || [])[0];
      const productId = firstItem?.product_id || firstItem?.id || "";
      const reviewUrl = `${APP_URL}/review?order=${orderId}&product=${productId}`;

      // Copy to clipboard
      await navigator.clipboard.writeText(reviewUrl);
      toast.success("Review link copied to clipboard!\n\nPaste it into your chat with the customer.");
    } catch (err) {
      toast.error("Failed to copy link: " + err.message);
    }
    setSendingReview(null);
  };

  const formatDate = (d) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

  const getChannel = (ch) => channelLabels[ch] || channelLabels.manual;

  const openCreateModal = async () => {
    setShowCreateModal(true);
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) return;
      const acctId = effectiveAccountId || user.id;
      const { data } = await supabase
        .from("products")
        .select("id, name, price, stock")
        .eq("account_id", acctId)
        .eq("status", "active")
        .order("name", { ascending: true })
        .limit(100);
      setCatalogProducts(data || []);
      if (data?.length && !newOrderForm.product_id) {
        setNewOrderForm((prev) => ({ ...prev, product_id: data[0].id }));
      }
    } catch {
      // ignore
    }
  };

  const handleCreateOrder = async (e) => {
    e.preventDefault();
    if (!newOrderForm.product_id) {
      toast.error("Please select a product");
      return;
    }
    setCreatingOrder(true);
    try {
      const res = await fetch("/api/orders/manage", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customer_name: newOrderForm.customer_name || "Walk-in Customer",
          customer_phone: newOrderForm.customer_phone,
          items: [{ product_id: newOrderForm.product_id, quantity: Number(newOrderForm.quantity) || 1 }],
          payment_method: newOrderForm.payment_method,
          shipping_address: newOrderForm.shipping_address,
          notes: newOrderForm.notes,
          store_id: currentStoreId || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to create order");
      toast.success(`Order ${data.order.order_number} created!`);
      setShowCreateModal(false);
      setNewOrderForm({ customer_name: "", customer_phone: "", product_id: catalogProducts[0]?.id || "", quantity: 1, payment_method: "cod", shipping_address: "", notes: "" });
      fetchOrders();
    } catch (err) {
      toast.error(err.message || "Failed to create order");
    } finally {
      setCreatingOrder(false);
    }
  };

  const patchOrder = async (orderId, patch, successMsg) => {
    setUpdatingOrder(true);
    try {
      const res = await fetch("/api/orders/manage", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ orderId, ...patch }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Failed to update order");
      if (viewOrder?.id === orderId) setViewOrder(data.order);
      toast.success(successMsg || "Order updated");
      fetchOrders();
    } catch (err) {
      toast.error(err.message || "Failed to update order");
    } finally {
      setUpdatingOrder(false);
    }
  };

  const handleCancelOrRefund = async (order) => {
    const isPaid = order.payment_status === "paid";
    const ok = await confirmAction({
      title: isPaid ? "Cancel & Mark Refunded?" : "Cancel Order?",
      message: `Cancel order ${order.order_number}? Linked product inventory will be automatically restored.`,
      confirmText: isPaid ? "Cancel & Refund" : "Cancel Order",
      danger: true,
    });
    if (!ok) return;
    await patchOrder(
      order.id,
      { status: "cancelled", ...(isPaid ? { payment_status: "refunded" } : {}) },
      "Order cancelled and inventory restored"
    );
  };

  const handleExportCsv = (format = "standard") => {
    if (!orders || orders.length === 0) {
      toast.warning("No orders to export for this filter.");
      return;
    }
    const csv = generateOrdersCsv(orders, format);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sellora-orders-${format}-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    toast.success(`Exported ${orders.length} order(s) in ${format.toUpperCase()} CSV format`);
  };

  const handlePrintInvoices = (targetOrders) => {
    const list = Array.isArray(targetOrders) ? targetOrders : [targetOrders].filter(Boolean);
    if (list.length === 0) {
      toast.warning("No orders to print.");
      return;
    }
    const html = buildPrintableInvoiceHtml(list, { business_name: "Sellora Store" });
    const w = window.open("", "_blank", "width=860,height=900");
    if (!w) {
      toast.error("Popup blocked — please allow popups to print invoices.");
      return;
    }
    w.document.open();
    w.document.write(html);
    w.document.close();
  };

  const handleToggleBlacklist = async (order) => {
    const customerId = order?.customer?.id || order?.customer_id;
    if (!customerId) {
      toast.error("No linked customer record to blacklist");
      return;
    }
    const nextState = !order?.customer?.is_blacklisted;
    const ok = await confirmAction({
      title: nextState ? "Blacklist Customer from COD?" : "Remove Customer from Blacklist?",
      message: nextState
        ? `${order.customer?.name || "This customer"} will be blocked from Cash on Delivery and required to pay via InstaPay / Wallet.`
        : `Allow ${order.customer?.name || "this customer"} to place Cash on Delivery orders again?`,
      confirmText: nextState ? "Blacklist Customer" : "Remove Blacklist",
      danger: nextState,
    });
    if (!ok) return;

    setUpdatingOrder(true);
    try {
      const res = await fetch("/api/customers/blacklist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          customerId,
          is_blacklisted: nextState,
          reason: nextState ? `Flagged from order ${order.order_number}` : "",
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to update blacklist");
      toast.success(nextState ? "Customer blacklisted from COD" : "Customer removed from blacklist");
      if (viewOrder?.id === order.id) {
        setViewOrder((prev) => ({
          ...prev,
          customer: { ...(prev.customer || {}), is_blacklisted: nextState },
        }));
      }
      fetchOrders();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUpdatingOrder(false);
    }
  };

  return (
    <>
      <div className="page-header">
        <h1>Orders</h1>
        <div className="page-header-actions" style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExportCsv("bosta")} title="Export Bosta-ready Excel CSV">
            <Download size={14} /> Bosta CSV
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExportCsv("mylerz")} title="Export Mylerz-ready Excel CSV">
            <Download size={14} /> Mylerz CSV
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => handleExportCsv("standard")} title="Export full Orders CSV">
            <Download size={14} /> CSV
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => handlePrintInvoices(orders)} title="Print invoices for current filtered orders">
            <Printer size={14} /> Print All
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={openCreateModal}>
            <Plus size={15} /> Create Order
          </button>
        </div>
      </div>

      <div className="filter-bar">
        <div className="filter-tabs">
          {[
            { key: "all", label: "All" },
            { key: "pending_verification", label: "Awaiting Verification" },
            { key: "pending", label: "Pending" },
            { key: "confirmed", label: "Confirmed" },
            { key: "processing", label: "Processing" },
            { key: "shipped", label: "Shipped" },
            { key: "delivered", label: "Delivered" },
            { key: "cancelled", label: "Cancelled" },
          ].map((f) => (
            <button key={f.key} className={`filter-tab ${filter === f.key ? "active" : ""}`} onClick={() => setFilter(f.key)}>
              {f.label}
            </button>
          ))}
        </div>
        <div className="filter-search">
          <Search size={14} />
          <input type="text" placeholder="Search by order #..." value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      </div>

      <div className="dashboard-panel">
        <div className="dashboard-panel-body" style={{ padding: 0 }}>
          {loading ? (
            <PageSkeleton showStats={false} showTable={false} />
          ) : (
          <div className="table-scroll-wrapper">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Customer</th>
                  <th>Items</th>
                  <th>Total</th>
                  <th>Status</th>
                  <th>Channel</th>
                  <th>Date</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.id}>
                    <td style={{ fontWeight: 600, color: "var(--accent-primary-light)" }}>
                      <div>{order.order_number}</div>
                      {order.payment_status === "pending_verification" && (
                        <button
                          type="button"
                          onClick={() => { setViewOrder(order); setTrackingDraft(order.tracking_number || ""); }}
                          style={{
                            marginTop: 4,
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            fontSize: 10,
                            fontWeight: 600,
                            padding: "2px 7px",
                            borderRadius: 999,
                            cursor: "pointer",
                            border: order.payment_ocr_result?.duplicate_reference_detected
                              ? "1px solid rgba(239,68,68,0.45)"
                              : "1px solid rgba(245,158,11,0.45)",
                            background: order.payment_ocr_result?.duplicate_reference_detected
                              ? "rgba(239,68,68,0.14)"
                              : "rgba(245,158,11,0.14)",
                            color: order.payment_ocr_result?.duplicate_reference_detected ? "#f87171" : "#fbbf24",
                          }}
                        >
                          <AlertTriangle size={10} />
                          {order.payment_ocr_result?.duplicate_reference_detected ? "Duplicate Ref" : "Verify Proof"}
                        </button>
                      )}
                    </td>
                    <td>
                      <div style={{ fontWeight: 500, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span>{order.customer?.name || "Unknown"}</span>
                        {(order.customer?.is_blacklisted || order.cod_risk_level === "high") && (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 700,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "rgba(239,68,68,0.16)",
                              color: "#f87171",
                              border: "1px solid rgba(239,68,68,0.4)",
                            }}
                          >
                            {order.customer?.is_blacklisted ? "Blacklisted" : "High COD Risk"}
                          </span>
                        )}
                        {!order.customer?.is_blacklisted && order.cod_risk_level === "medium" && (
                          <span
                            style={{
                              fontSize: 10,
                              fontWeight: 600,
                              padding: "1px 6px",
                              borderRadius: 999,
                              background: "rgba(245,158,11,0.14)",
                              color: "#fbbf24",
                              border: "1px solid rgba(245,158,11,0.35)",
                            }}
                          >
                            Med Risk
                          </span>
                        )}
                      </div>
                      <div style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>{order.customer?.phone}</div>
                    </td>
                    <td>
                      {(order.items || []).map((item, i) => (
                        <div key={i} style={{ fontSize: "var(--font-size-xs)" }}>{item.quantity || item.qty || 1}x {item.name}</div>
                      ))}
                    </td>
                    <td style={{ fontWeight: 700 }}>{order.total?.toLocaleString()} {order.currency}</td>
                    <td>
                      <StatusPipeline
                        status={order.status}
                        size="sm"
                        onAdvance={(newStatus) => updateStatus(order.id, newStatus)}
                      />
                    </td>
                    <td>
                      <span className={`channel-badge ${order.channel}`}>
                        {getChannel(order.channel).emoji} {getChannel(order.channel).label}
                      </span>
                    </td>
                    <td style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>{formatDate(order.created_at)}</td>
                    <td>
                      <button className="topbar-btn" style={{ width: 30, height: 30 }} title="View" onClick={() => { setViewOrder(order); setTrackingDraft(order.tracking_number || ""); }}>
                        <Eye size={14} />
                      </button>
                      <button
                        className="topbar-btn"
                        style={{ width: 30, height: 30, marginLeft: 4 }}
                        title="Track Shipment"
                        onClick={() => { window.open(`/dashboard/shipping?order=${order.id}`, '_self'); }}
                      >
                        <Truck size={14} />
                      </button>
                      {order.payment_status !== "paid" && (
                        <button className="topbar-btn" style={{ width: 30, height: 30, marginLeft: 4 }} title="Generate Payment Link" onClick={() => generatePaymentLink(order.id)} disabled={generatingLink === order.id}>
                          {generatingLink === order.id ? <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> : <Link2 size={14} />}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
                {orders.length === 0 && (
                  <tr><td colSpan="8"><EmptyState type="orders" title="No orders yet" description="Your first order will appear here once a customer places one." /></td></tr>
                )}
              </tbody>
            </table>
          </div>
          )}
        </div>
      </div>

      {/* ═══ Order Detail Modal ═══ */}
      {viewOrder && createPortal(
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setViewOrder(null)}>
          <div className="modal" style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <h3>Order {viewOrder.order_number}</h3>
              <button className="modal-close" onClick={() => setViewOrder(null)}><X size={18} /></button>
            </div>
            <div className="modal-body" style={{ maxHeight: "65vh", overflowY: "auto" }}>
              {/* Status & Date */}
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "var(--space-lg)" }}>
                <span className={`status-badge ${statusColors[viewOrder.status] || ""}`}>
                  {viewOrder.status?.charAt(0).toUpperCase() + viewOrder.status?.slice(1)}
                </span>
                <span style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>
                  {formatDate(viewOrder.created_at)}
                </span>
              </div>

              {/* Customer Info */}
              <div style={{ background: "var(--bg-glass)", borderRadius: "var(--radius-md)", padding: "var(--space-md)", marginBottom: "var(--space-lg)", border: "1px solid var(--border-subtle)" }}>
                <div style={{ fontSize: 11, color: "var(--text-tertiary)", textTransform: "uppercase", letterSpacing: 1, marginBottom: "var(--space-sm)" }}>Customer</div>
                <div style={{ fontWeight: 600 }}>{viewOrder.customer?.name || "Unknown"}</div>
                {viewOrder.customer?.phone && <div style={{ fontSize: "var(--font-size-sm)", color: "var(--text-secondary)" }}>{viewOrder.customer.phone}</div>}
              </div>

              {/* Items */}
              <div style={{ marginBottom: "var(--space-lg)" }}>
                <div style={{ fontSize: 11, color: "var(--text-tertiary)", textTransform: "uppercase", letterSpacing: 1, marginBottom: "var(--space-sm)", display: "flex", alignItems: "center", gap: 6 }}>
                  <Package size={12} /> Items
                </div>
                {(viewOrder.items || []).map((item, i) => {
                  const qty = item.quantity || item.qty || 1;
                  return (
                    <div key={i} style={{ display: "flex", justifyContent: "space-between", padding: "var(--space-sm) 0", borderBottom: i < viewOrder.items.length - 1 ? "1px solid var(--border-subtle)" : "none" }}>
                      <span style={{ fontSize: "var(--font-size-sm)" }}>{qty}x {item.name}</span>
                      <span style={{ fontSize: "var(--font-size-sm)", fontWeight: 600 }}>{(Number(item.price || 0) * qty).toLocaleString()} {viewOrder.currency}</span>
                    </div>
                  );
                })}
                <div style={{ display: "flex", justifyContent: "space-between", paddingTop: "var(--space-sm)", marginTop: "var(--space-sm)", borderTop: "2px solid var(--border-medium)" }}>
                  <span style={{ fontWeight: 700 }}>Total</span>
                  <span style={{ fontWeight: 800, fontSize: "var(--font-size-lg)", color: "var(--accent-green)" }}>{viewOrder.total?.toLocaleString()} {viewOrder.currency}</span>
                </div>
              </div>

              {/* Details Grid */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-md)" }}>
                <div style={{ background: "var(--bg-glass)", padding: "var(--space-md)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ fontSize: 10, color: "var(--text-tertiary)", textTransform: "uppercase", display: "flex", alignItems: "center", gap: 4, marginBottom: 4 }}>
                    <CreditCard size={10} /> Payment
                  </div>
                  <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 500 }}>
                    {viewOrder.payment_status?.charAt(0).toUpperCase() + viewOrder.payment_status?.slice(1) || "Unpaid"}
                  </div>
                  {viewOrder.payment_method && <div style={{ fontSize: 10, color: "var(--text-tertiary)" }}>{viewOrder.payment_method}</div>}
                </div>
                <div style={{ background: "var(--bg-glass)", padding: "var(--space-md)", borderRadius: "var(--radius-md)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ fontSize: 10, color: "var(--text-tertiary)", textTransform: "uppercase", display: "flex", alignItems: "center", gap: 4, marginBottom: 4 }}>
                    Channel
                  </div>
                  <div style={{ fontSize: "var(--font-size-sm)", fontWeight: 500 }}>
                    {getChannel(viewOrder.channel).emoji} {getChannel(viewOrder.channel).label}
                  </div>
                </div>
              </div>

              {/* Shipping Address */}
              {viewOrder.shipping_address && (
                <div style={{ background: "var(--bg-glass)", padding: "var(--space-md)", borderRadius: "var(--radius-md)", marginTop: "var(--space-md)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ fontSize: 10, color: "var(--text-tertiary)", textTransform: "uppercase", display: "flex", alignItems: "center", gap: 4, marginBottom: 4 }}>
                    <MapPin size={10} /> Shipping Address
                  </div>
                  <div style={{ fontSize: "var(--font-size-sm)" }}>{viewOrder.shipping_address}</div>
                  {viewOrder.tracking_number && <div style={{ fontSize: 10, color: "var(--accent-primary-light)", marginTop: 4 }}>Tracking: {viewOrder.tracking_number}</div>}
                </div>
              )}

              {/* Notes */}
              {viewOrder.notes && (
                <div style={{ background: "var(--bg-glass)", padding: "var(--space-md)", borderRadius: "var(--radius-md)", marginTop: "var(--space-md)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ fontSize: 10, color: "var(--text-tertiary)", textTransform: "uppercase", display: "flex", alignItems: "center", gap: 4, marginBottom: 4 }}>
                    <StickyNote size={10} /> Notes
                  </div>
                  <div style={{ fontSize: "var(--font-size-sm)", color: "var(--text-secondary)" }}>{viewOrder.notes}</div>
                </div>
              )}
              {/* Payment Proof Review (InstaPay / Mobile Wallet / Bank Transfer) */}
              {(viewOrder.payment_screenshot_url || viewOrder.payment_ocr_result || viewOrder.payment_status === "pending_verification") && (
                <div
                  style={{
                    background: "var(--bg-glass)",
                    padding: "var(--space-md)",
                    borderRadius: "var(--radius-md)",
                    marginTop: "var(--space-md)",
                    border: viewOrder.payment_ocr_result?.duplicate_reference_detected
                      ? "1px solid rgba(239,68,68,0.5)"
                      : viewOrder.payment_status === "pending_verification"
                      ? "1px solid rgba(245,158,11,0.45)"
                      : "1px solid var(--border-subtle)",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", letterSpacing: 0.8, display: "flex", alignItems: "center", gap: 6 }}>
                      <FileImage size={13} /> Payment Proof Review
                    </div>
                    <span
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        padding: "2px 8px",
                        borderRadius: 999,
                        background:
                          viewOrder.payment_status === "paid"
                            ? "rgba(34,197,94,0.15)"
                            : viewOrder.payment_status === "failed"
                            ? "rgba(239,68,68,0.15)"
                            : "rgba(245,158,11,0.15)",
                        color:
                          viewOrder.payment_status === "paid"
                            ? "#4ade80"
                            : viewOrder.payment_status === "failed"
                            ? "#f87171"
                            : "#fbbf24",
                      }}
                    >
                      {String(viewOrder.payment_status || "pending_verification").replace(/_/g, " ")}
                    </span>
                  </div>

                  {viewOrder.payment_ocr_result?.duplicate_reference_detected && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "flex-start",
                        gap: 8,
                        padding: "8px 10px",
                        borderRadius: "var(--radius-sm)",
                        background: "rgba(239,68,68,0.14)",
                        border: "1px solid rgba(239,68,68,0.4)",
                        color: "#fca5a5",
                        fontSize: 12,
                        marginBottom: 10,
                      }}
                    >
                      <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                      <div>
                        <strong>Duplicate transaction reference detected!</strong> Ref{" "}
                        <code>{viewOrder.payment_ocr_result.transaction_ref}</code> was already used on Order{" "}
                        <strong>#{viewOrder.payment_ocr_result.duplicate_order_number || "previous"}</strong>. Verify your bank/wallet balance before approving.
                      </div>
                    </div>
                  )}

                  {viewOrder.payment_screenshot_url && (
                    <a
                      href={viewOrder.payment_screenshot_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{ display: "block", marginBottom: 10 }}
                    >
                      <img
                        src={viewOrder.payment_screenshot_url}
                        alt="Customer payment proof"
                        style={{
                          width: "100%",
                          maxHeight: 220,
                          objectFit: "contain",
                          borderRadius: "var(--radius-sm)",
                          background: "rgba(0,0,0,0.35)",
                          border: "1px solid var(--border-subtle)",
                        }}
                      />
                    </a>
                  )}

                  {viewOrder.payment_ocr_result && (
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 12, marginBottom: 10 }}>
                      <div>
                        <span style={{ color: "var(--text-tertiary)" }}>Ref: </span>
                        <strong>{viewOrder.payment_ocr_result.transaction_ref || "Not extracted"}</strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--text-tertiary)" }}>Extracted Amount: </span>
                        <strong>
                          {viewOrder.payment_ocr_result.amount ?? "—"} {viewOrder.currency}
                        </strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--text-tertiary)" }}>Amount Match: </span>
                        <strong style={{ color: viewOrder.payment_ocr_result.amount_match ? "#4ade80" : "#fbbf24" }}>
                          {viewOrder.payment_ocr_result.amount_match ? "Matches Order Total" : "Needs Manual Check"}
                        </strong>
                      </div>
                      <div>
                        <span style={{ color: "var(--text-tertiary)" }}>Provider: </span>
                        <strong>{viewOrder.payment_ocr_result.payment_method || viewOrder.payment_method || "—"}</strong>
                      </div>
                    </div>
                  )}

                  {viewOrder.payment_status !== "paid" && (
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={updatingOrder}
                        onClick={() =>
                          patchOrder(
                            viewOrder.id,
                            { payment_decision: "approve" },
                            "Payment approved, order confirmed & customer notified"
                          )
                        }
                      >
                        <CheckCircle2 size={14} /> Approve Payment &amp; Confirm
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        style={{ color: "#f87171", borderColor: "rgba(239,68,68,0.35)" }}
                        disabled={updatingOrder}
                        onClick={() =>
                          patchOrder(
                            viewOrder.id,
                            { payment_decision: "reject" },
                            "Payment proof rejected & customer notified"
                          )
                        }
                      >
                        <XCircle size={14} /> Reject Proof
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Payment & Tracking Management */}
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-md)", marginTop: "var(--space-md)" }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Payment Status</label>
                  <select
                    className="form-input"
                    value={viewOrder.payment_status || "pending"}
                    disabled={updatingOrder}
                    onChange={(e) => patchOrder(viewOrder.id, { payment_status: e.target.value }, "Payment status updated")}
                  >
                    <option value="pending">Pending</option>
                    <option value="awaiting_payment">Awaiting Payment</option>
                    <option value="pending_verification">Pending Verification</option>
                    <option value="paid">Paid</option>
                    <option value="failed">Failed</option>
                    <option value="refunded">Refunded</option>
                  </select>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Tracking Number</label>
                  <div style={{ display: "flex", gap: 6 }}>
                    <input
                      type="text"
                      className="form-input"
                      placeholder="e.g. AWB-12345"
                      value={trackingDraft}
                      onChange={(e) => setTrackingDraft(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={updatingOrder}
                      onClick={() => patchOrder(viewOrder.id, { tracking_number: trackingDraft }, "Tracking number saved")}
                    >
                      Save
                    </button>
                  </div>
                </div>
              </div>
            </div>
            <div className="modal-footer" style={{ flexWrap: "wrap", gap: 8 }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => handlePrintInvoices([viewOrder])}
              >
                <Printer size={13} /> Print Invoice
              </button>
              {(viewOrder.customer?.id || viewOrder.customer_id) && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={
                    viewOrder.customer?.is_blacklisted
                      ? { color: "#4ade80", borderColor: "rgba(34,197,94,0.35)" }
                      : { color: "#fbbf24", borderColor: "rgba(245,158,11,0.35)" }
                  }
                  disabled={updatingOrder}
                  onClick={() => handleToggleBlacklist(viewOrder)}
                >
                  <ShieldAlert size={13} /> {viewOrder.customer?.is_blacklisted ? "Unblacklist" : "Blacklist COD"}
                </button>
              )}
              {viewOrder.status !== "cancelled" && viewOrder.status !== "returned" && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ color: "var(--accent-red)", borderColor: "rgba(239,68,68,0.3)" }}
                  disabled={updatingOrder}
                  onClick={() => handleCancelOrRefund(viewOrder)}
                >
                  <RotateCcw size={13} /> {viewOrder.payment_status === "paid" ? "Cancel & Refund" : "Cancel Order"}
                </button>
              )}
              {viewOrder.payment_status !== "paid" && viewOrder.status !== "cancelled" && (
                <button className="btn btn-secondary btn-sm" onClick={() => generatePaymentLink(viewOrder.id)} disabled={generatingLink === viewOrder.id}>
                  {generatingLink === viewOrder.id ? <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> : <Link2 size={14} />}
                  {viewOrder.payment_link ? "Copy Payment Link" : "Payment Link"}
                </button>
              )}
              {viewOrder.status === "delivered" && (
                <button className="btn btn-secondary btn-sm" onClick={() => sendReviewRequest(viewOrder.id)} disabled={sendingReview === viewOrder.id}>
                  {sendingReview === viewOrder.id ? <Loader2 size={14} style={{ animation: "spin 1s linear infinite" }} /> : <Star size={14} />}
                  Copy Review Link
                </button>
              )}
              <button className="btn btn-secondary btn-sm" style={{ marginInlineStart: "auto" }} onClick={() => setViewOrder(null)}>Close</button>
            </div>
          </div>
        </div>
      , document.body)}

      {/* ═══ Create Manual Order Modal ═══ */}
      {showCreateModal && createPortal(
        <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && setShowCreateModal(false)}>
          <div className="modal" style={{ maxWidth: 500 }}>
            <div className="modal-header">
              <h3>Create Order</h3>
              <button className="modal-close" onClick={() => setShowCreateModal(false)}><X size={18} /></button>
            </div>
            <form onSubmit={handleCreateOrder}>
              <div className="modal-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">Customer Name</label>
                    <input className="form-input" required placeholder="Customer full name" value={newOrderForm.customer_name} onChange={(e) => setNewOrderForm((p) => ({ ...p, customer_name: e.target.value }))} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">Phone</label>
                    <input className="form-input" placeholder="+20 10..." value={newOrderForm.customer_phone} onChange={(e) => setNewOrderForm((p) => ({ ...p, customer_phone: e.target.value }))} />
                  </div>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr", gap: 10 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">Product</label>
                    <select className="form-input" required value={newOrderForm.product_id} onChange={(e) => setNewOrderForm((p) => ({ ...p, product_id: e.target.value }))}>
                      {catalogProducts.length === 0 && <option value="">No active products</option>}
                      {catalogProducts.map((p) => (
                        <option key={p.id} value={p.id}>{p.name} — {p.price} (Stock: {p.stock ?? 0})</option>
                      ))}
                    </select>
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label className="form-label">Quantity</label>
                    <input type="number" min="1" className="form-input" value={newOrderForm.quantity} onChange={(e) => setNewOrderForm((p) => ({ ...p, quantity: e.target.value }))} />
                  </div>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Payment Method</label>
                  <select className="form-input" value={newOrderForm.payment_method} onChange={(e) => setNewOrderForm((p) => ({ ...p, payment_method: e.target.value }))}>
                    <option value="cod">Cash on Delivery (COD)</option>
                    <option value="instapay">InstaPay</option>
                    <option value="vodafone_cash">Vodafone Cash / Wallet</option>
                  </select>
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Shipping Address</label>
                  <input className="form-input" placeholder="Street, City, Building..." value={newOrderForm.shipping_address} onChange={(e) => setNewOrderForm((p) => ({ ...p, shipping_address: e.target.value }))} />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label className="form-label">Notes</label>
                  <textarea className="form-input" rows={2} placeholder="Optional delivery notes..." value={newOrderForm.notes} onChange={(e) => setNewOrderForm((p) => ({ ...p, notes: e.target.value }))} />
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" className="btn btn-secondary" onClick={() => setShowCreateModal(false)}>Cancel</button>
                <button type="submit" className="btn btn-primary" disabled={creatingOrder || catalogProducts.length === 0}>
                  {creatingOrder ? "Creating..." : "Create Order"}
                </button>
              </div>
            </form>
          </div>
        </div>
      , document.body)}
    </>
  );
}
