"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Users, Search, X, Edit, Phone, Mail, MapPin, Target,
  MessageCircle, ShoppingBag, Clock, Loader2, Save,
  Plus, Sparkles
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useCurrentStore } from "@/lib/store-context";
import { useEffectiveAccount } from "@/lib/account-context";
import CustomerCRMPanel from "../components/CustomerCRMPanel";
import { useToast } from "../components/ToastProvider";
import { PageSkeleton } from "@/components/SkeletonLoader";

export default function CustomersPage() {
  const toast = useToast();
  const [customers, setCustomers] = useState([]);
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);

  // Magic Search (AI-powered natural language search)
  const [magicSearch, setMagicSearch] = useState("");
  const [magicMode, setMagicMode] = useState(false);
  const [magicSearching, setMagicSearching] = useState(false);
  const [magicExplanation, setMagicExplanation] = useState("");

  const runMagicSearch = useCallback(async (query) => {
    if (!query.trim()) {
      setMagicMode(false);
      setMagicExplanation("");
      return;
    }
    setMagicSearching(true);
    setMagicMode(true);
    try {
      const res = await fetch("/api/ai/magic-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Search failed");
      setCustomers(data.customers || []);
      setMagicExplanation(data.explanation || "");
      toast.success(`Found ${data.customers?.length || 0} customers`);
    } catch (e) {
      toast.error("Magic search failed: " + e.message);
      setMagicMode(false);
    } finally {
      setMagicSearching(false);
    }
  }, [toast]);

  // Enrichment Panel
  const [activeCustomer, setActiveCustomer] = useState(null);
  const [failedAvatars, setFailedAvatars] = useState({});
  const markAvatarFailed = (key) => {
    if (!key) return;
    setFailedAvatars((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  };
  const getAvatarSrc = (customer) => {
    if (!customer) return null;
    const ch = (customer.channel || customer.platform || "").toLowerCase();
    if (customer.id && (ch === "instagram" || ch === "facebook")) {
      return `/api/customers/${customer.id}/avatar`;
    }
    return customer.profile_pic_url || null;
  };
  const hasValidAvatar = (customer) => {
    const src = getAvatarSrc(customer);
    return Boolean(src && !failedAvatars[src]);
  };
  const getInitials = (name) =>
    (name || "?")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((n) => n[0]?.toUpperCase() || "")
      .join("") || "?";
  const [customerOrders, setCustomerOrders] = useState([]);
  const [customerConvs, setCustomerConvs] = useState([]);
  const [editMode, setEditMode] = useState(false);
  const [saving, setSaving] = useState(false);
  
  // Edit Form Fields
  const [editForm, setEditForm] = useState({
    name: "", phone: "", email: "", address: "", tags: []
  });
  const [newTag, setNewTag] = useState("");

  const { currentStoreId } = useCurrentStore();
  const { effectiveAccountId, role } = useEffectiveAccount();

  const supabase = createClient();
  const [userId, setUserId] = useState(null);
  const [teamMembers, setTeamMembers] = useState([]);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      if (data?.user) setUserId(data.user.id);
    });
    fetch("/api/team-members")
      .then((r) => r.json())
      .then((d) => setTeamMembers(d.assignees || []))
      .catch(() => {});
  }, [supabase]);

  const fetchCustomers = useCallback(async () => {
    setLoading(true);
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }

    const accId = effectiveAccountId || user.id;
    let query = supabase.from("customers").select("*").eq("account_id", accId).order("total_spent", { ascending: false });

    // Team members (agent role) only see customers assigned to them.
    // Owner + admin see all customers.
    if (role === "agent") {
      query = query.eq("assigned_to", user.id);
    }

    if (filter === "vip") query = query.contains("tags", ["VIP"]);
    if (filter === "new") query = query.contains("tags", ["New"]);
    if (filter === "whatsapp") query = query.eq("channel", "whatsapp");
    if (filter === "instagram") query = query.eq("channel", "instagram");
    if (filter === "facebook") query = query.eq("channel", "facebook");
    if (search) query = query.ilike("name", `%${search}%`);
    if (currentStoreId) query = query.or(`store_id.eq.${currentStoreId},store_id.is.null`);

    const { data, error } = await query;
    if (!error) setCustomers(data || []);
    setLoading(false);
  }, [filter, search, currentStoreId, effectiveAccountId, role]);

  // Assign a customer to a team member (or owner)
  const assignCustomer = async (customerId, assigneeId) => {
    try {
      const res = await fetch(`/api/customers/${customerId}/assign`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ assigneeId: assigneeId || null }),
      });
      const data = await res.json();
      if (res.ok) {
        setCustomers((prev) =>
          prev.map((c) => (c.id === customerId ? { ...c, assigned_to: assigneeId || null, assigned_at: data.customer?.assigned_at } : c))
        );
        toast.success(assigneeId ? "Customer assigned" : "Customer unassigned");
      } else {
        toast.error(data.error || "Failed to assign");
      }
    } catch (e) {
      toast.error("Network error");
    }
  };

  useEffect(() => { fetchCustomers(); }, [fetchCustomers]);

  const loadCustomerDetails = async (customer) => {
    setActiveCustomer(customer);
    setEditForm({
      name: customer.name || "",
      phone: customer.phone || "",
      email: customer.email || "",
      address: customer.address || "",
      tags: customer.tags || [],
    });
    setEditMode(false);
    
    // Fetch recent orders
    const { data: orders } = await supabase
      .from("orders")
      .select("*")
      .eq("customer_id", customer.id)
      .order("created_at", { ascending: false })
      .limit(5);
    setCustomerOrders(orders || []);

    // Fetch recent conversations
    const { data: convs } = await supabase
      .from("conversations")
      .select("*")
      .eq("customer_id", customer.id)
      .order("created_at", { ascending: false })
      .limit(5);
    setCustomerConvs(convs || []);
  };

  const handleSaveEnrichment = async () => {
    setSaving(true);
    const { data: { user } } = await supabase.auth.getUser();
    const { error } = await supabase
      .from("customers")
      .update({
        name: editForm.name,
        phone: editForm.phone,
        email: editForm.email,
        address: editForm.address,
        tags: editForm.tags,
      })
      .eq("id", activeCustomer.id)
      .eq("account_id", user?.id);
      
    if (!error) {
      setActiveCustomer({ ...activeCustomer, ...editForm });
      setEditMode(false);
      fetchCustomers();
    } else {
      toast.error("Error saving: " + error.message);
    }
    setSaving(false);
  };

  const addTag = () => {
    if (newTag.trim() && !editForm.tags.includes(newTag.trim())) {
      setEditForm({ ...editForm, tags: [...editForm.tags, newTag.trim()] });
      setNewTag("");
    }
  };

  const removeTag = (tagToRemove) => {
    setEditForm({ ...editForm, tags: editForm.tags.filter(t => t !== tagToRemove) });
  };

  const formatDate = (d) => {
    if (!d) return "Unknown";
    const diff = Date.now() - new Date(d).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
  };

  const getChannelIcon = (channel) => {
    switch (channel) {
      case "whatsapp": return "📱";
      case "instagram": return "📸";
      case "facebook": return "💬";
      default: return "✉️";
    }
  };

  return (
    <div style={{ display: "flex", minHeight: "calc(100vh - 64px)", margin: "calc(var(--space-xl) * -1)" }}>
      {/* ═══ Main Customer List ═══ */}
      <div style={{ flex: 1, padding: "var(--space-xl)", overflowY: "auto" }}>
        <div className="page-header" style={{ marginBottom: "var(--space-md)" }}>
          <h1>Customers</h1>
          <div className="page-header-actions">
            <span style={{ fontSize: "var(--font-size-sm)", color: "var(--text-tertiary)" }}>
              {customers.length} total customers
            </span>
          </div>
        </div>

        <div className="filter-bar" style={{ marginBottom: "var(--space-lg)" }}>
          <div className="filter-tabs">
            {[
              { key: "all", label: "All" },
              { key: "vip", label: "VIP" },
              { key: "new", label: "New" },
              { key: "whatsapp", label: "WhatsApp" },
              { key: "instagram", label: "Instagram" },
              { key: "facebook", label: "Facebook" },
            ].map((f) => (
              <button key={f.key} className={`filter-tab ${filter === f.key ? "active" : ""}`} onClick={() => setFilter(f.key)}>
                {f.label}
              </button>
            ))}
          </div>
          <div className="filter-search">
            <Search size={14} />
            <input type="text" placeholder="Search customers..." value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>

          {/* Magic Search — AI-powered natural language search */}
          <div style={{
            display: "flex", gap: 8, alignItems: "center",
            background: "linear-gradient(135deg, rgba(108, 92, 231, 0.08) 0%, rgba(162, 155, 254, 0.04) 100%)",
            border: "1px solid rgba(108, 92, 231, 0.2)",
            borderRadius: 12, padding: "6px 12px", flex: 1, maxWidth: 400,
          }}>
            <Sparkles size={14} color="#6c5ce7" />
            <input
              type="text"
              placeholder='Try: "customers who spent over $200" or "angry customers"'
              value={magicSearch}
              onChange={(e) => setMagicSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") runMagicSearch(magicSearch); }}
              style={{
                background: "transparent", border: "none", outline: "none",
                flex: 1, fontSize: 13, color: "var(--text-primary)", fontFamily: "inherit",
              }}
            />
            {magicSearching && <Loader2 size={14} className="spin" color="#6c5ce7" />}
            <button
              onClick={() => runMagicSearch(magicSearch)}
              disabled={magicSearching || !magicSearch.trim()}
              style={{
                background: "linear-gradient(135deg, #6c5ce7 0%, #a29bfe 100%)",
                border: "none", borderRadius: 8, padding: "4px 10px",
                color: "#fff", fontSize: 11, fontWeight: 600, cursor: "pointer",
                opacity: magicSearching || !magicSearch.trim() ? 0.5 : 1,
              }}
            >
              Ask AI
            </button>
          </div>
        </div>

        {/* Magic Search explanation banner */}
        {magicMode && magicExplanation && (
          <div style={{
            display: "flex", alignItems: "center", gap: 8,
            padding: "8px 14px", marginBottom: 12,
            background: "rgba(108, 92, 231, 0.05)",
            border: "1px solid rgba(108, 92, 231, 0.2)",
            borderRadius: 8, fontSize: 12, color: "var(--text-secondary)",
          }}>
            <Sparkles size={12} color="#6c5ce7" />
            <span><strong>AI search:</strong> {magicExplanation}</span>
            <button
              onClick={() => { setMagicSearch(""); setMagicMode(false); setMagicExplanation(""); }}
              style={{ marginLeft: "auto", background: "none", border: "none", cursor: "pointer", color: "var(--text-tertiary)", fontSize: 11 }}
            >
              ✕ Clear
            </button>
          </div>
        )}

        <div className="dashboard-panel">
          <div className="dashboard-panel-body" style={{ padding: 0 }}>
            {loading ? (
              <PageSkeleton showStats={false} showTable={false} />
            ) : (
              <div className="table-scroll-wrapper">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Customer</th>
                    <th>Phone</th>
                    <th>Platform</th>
                    <th>Tags</th>
                    <th>Orders</th>
                    <th>Revenue</th>
                    <th>Assignee</th>
                  </tr>
                </thead>
                <tbody>
                  {customers.map((c) => (
                    <tr 
                      key={c.id} 
                      onClick={() => loadCustomerDetails(c)}
                      style={{ cursor: "pointer", background: activeCustomer?.id === c.id ? "rgba(108, 92, 231, 0.05)" : "" }}
                    >
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-sm)" }}>
                          <div style={{
                            width: 32, height: 32, borderRadius: "50%",
                            background: hasValidAvatar(c) ? "transparent" : "var(--accent-gradient)", display: "flex",
                            alignItems: "center", justifyContent: "center",
                            fontSize: 11, fontWeight: 700, flexShrink: 0,
                          }}>
                            {hasValidAvatar(c) ? (
                              <img
                                src={getAvatarSrc(c)}
                                alt=""
                                referrerPolicy="no-referrer"
                                onError={() => markAvatarFailed(getAvatarSrc(c))}
                                style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }}
                              />
                            ) : (
                              getInitials(c.name)
                            )}
                          </div>
                          <div>
                            <div style={{ fontWeight: 600, display: "flex", alignItems: "center", gap: 4 }}>
                              {c.name}
                              {c.is_returning && <span title="Returning Customer" style={{ fontSize: 10, background: "rgba(59,165,92,0.1)", color: "var(--accent-green)", padding: "0 4px", borderRadius: 4 }}>↩</span>}
                            </div>
                            <div style={{ fontSize: "var(--font-size-xs)", color: "var(--text-tertiary)" }}>{c.email || c.platform_id?.slice(0, 10)}</div>
                          </div>
                        </div>
                      </td>
                      <td style={{ fontSize: "var(--font-size-sm)" }}>{c.phone || "—"}</td>
                      <td>
                        <span className={`channel-badge ${c.channel || c.platform}`}>
                          {getChannelIcon(c.channel || c.platform)} {c.channel || c.platform}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: "flex", gap: 4, flexWrap: "wrap", maxWidth: 150 }}>
                          {(c.tags || []).slice(0, 2).map((tag, i) => (
                            <span key={i} style={{
                              padding: "2px 6px", borderRadius: 12,
                              fontSize: 9, fontWeight: 600,
                              background: "rgba(255,255,255,0.05)",
                              color: "var(--text-secondary)",
                              border: "1px solid var(--border-subtle)"
                            }}>
                              {tag}
                            </span>
                          ))}
                          {(c.tags || []).length > 2 && <span style={{ fontSize: 9, color: "var(--text-tertiary)" }}>+{c.tags.length - 2}</span>}
                        </div>
                      </td>
                      <td style={{ fontWeight: 600 }}>{c.total_orders || 0}</td>
                      <td style={{ fontWeight: 700, color: "var(--accent-green)" }}>{c.total_spent?.toLocaleString() || 0} EGP</td>
                      <td onClick={(e) => e.stopPropagation()}>
                        {/* Assignee dropdown (only owner/admin can change) */}
                        {role === "owner" || role === "admin" ? (
                          <select
                            value={c.assigned_to || ""}
                            onChange={(e) => assignCustomer(c.id, e.target.value)}
                            style={{
                              fontSize: 11, padding: "3px 8px", borderRadius: 12,
                              background: c.assigned_to ? (c.assigned_to === userId ? "rgba(108,92,231,0.15)" : "rgba(255,255,255,0.06)") : "transparent",
                              color: c.assigned_to ? (c.assigned_to === userId ? "var(--accent-primary-light)" : "var(--text-secondary)") : "var(--text-tertiary)",
                              border: "1px solid var(--border-subtle)", cursor: "pointer",
                              fontFamily: "inherit", fontWeight: 600,
                            }}
                            title="Assign customer to team member"
                          >
                            <option value="">Unassigned</option>
                            {teamMembers.map((m) => (
                              <option key={m.id} value={m.id}>
                                {m.display_name || m.name || m.email}
                              </option>
                            ))}
                          </select>
                        ) : (
                          /* Agent: read-only badge */
                          (() => {
                            const a = teamMembers.find((m) => m.id === c.assigned_to);
                            return a ? (
                              <span style={{
                                display: "inline-flex", alignItems: "center", gap: 4,
                                fontSize: 10, fontWeight: 600, padding: "2px 8px", borderRadius: 10,
                                background: c.assigned_to === userId ? "rgba(108,92,231,0.15)" : "rgba(255,255,255,0.06)",
                                color: c.assigned_to === userId ? "var(--accent-primary-light)" : "var(--text-secondary)",
                              }}>
                                {a.display_name || a.name || a.email}
                              </span>
                            ) : <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>—</span>;
                          })()
                        )}
                      </td>
                    </tr>
                  ))}
                  {customers.length === 0 && (
                    <tr><td colSpan="7" style={{ textAlign: "center", padding: "var(--space-2xl)", color: "var(--text-tertiary)" }}>No customers found</td></tr>
                  )}
                </tbody>
              </table>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ═══ Unified Customer CRM Drawer (single screen — no overlapping panels) ═══ */}
      {activeCustomer && (
        <CustomerCRMPanel
          customer={activeCustomer}
          onClose={() => {
            setActiveCustomer(null);
            fetchCustomers();
          }}
        />
      )}
    </div>
  );
}
