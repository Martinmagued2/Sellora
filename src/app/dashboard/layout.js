"use client";

import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  MessageCircle,
  LayoutDashboard,
  Package,
  ShoppingBag,
  Users,
  BarChart3,
  Settings,
  CreditCard,
  Search,
  Menu,
  X,
  Megaphone,
  Bot,
  HelpCircle,
  LogOut,
  Clock,
  ExternalLink,
  CheckCircle,
  AlertCircle,
  Info,
  Shield,
  Bell,
  Star,
  Tag,
  ShoppingCart,
  Target,
  Webhook,
  Zap,
  ChevronDown,
  Sparkles,
  Gift,
  Download,
  FlaskConical,
  Smartphone,
  Store,
  Truck,
  CheckSquare,
  RefreshCw,
} from "lucide-react";
import { Instagram, Facebook } from "@/lib/brandicons";
import { createClient } from "@/lib/supabase/client";
import { useAdminAuth } from "@/lib/use-admin-auth";
import { StoreProvider } from "@/lib/store-context";
import { EffectiveAccountProvider, useEffectiveAccount } from "@/lib/account-context";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import { useDevice } from "@/lib/use-device";
import PageTransition from "@/components/PageTransition";
import DashboardAnimations from "@/components/DashboardAnimations";

import CopilotPanel from "./components/CopilotPanel";
import NotificationBell from "./components/NotificationBell";
import ToastProvider, { useToast } from "./components/ToastProvider";
import ConfirmProvider from "./components/ConfirmProvider";
import InstallPrompt from "./components/InstallPrompt";
import ServiceWorkerRegistration from "./components/ServiceWorkerRegistration";
import PushSubscriptionManager from "./components/PushSubscriptionManager";
import StoreSwitcher from "./components/StoreSwitcher";
import BottomNav from "./components/BottomNav";
import CommandPalette from "./components/CommandPalette";
import ThemeToggle from "./components/ThemeToggle";
import KeyboardShortcutsHelp from "./components/KeyboardShortcutsHelp";
import { ActionToastContainer } from "./components/ActionToast";
import "./dashboard.css";

// Highlight matching search text
function highlightText(text, query) {
  if (!query || !text) return text;
  const q = query.toLowerCase();
  const t = String(text);
  const idx = t.toLowerCase().indexOf(q);
  if (idx === -1) return t;
  return (
    <>
      {t.slice(0, idx)}
      <span className="search-result-highlight">{t.slice(idx, idx + q.length)}</span>
      {t.slice(idx + q.length)}
    </>
  );
}

const sidebarLinks = [
  {
    sectionKey: "nav_section_core",
    section: "Core",
    links: [
      { href: "/dashboard", icon: LayoutDashboard, labelKey: "nav_dashboard", label: "Dashboard" },
      { href: "/dashboard/conversations", icon: MessageCircle, labelKey: "nav_conversations", label: "Unified Inbox", badgeKey: "conversations" },
      { href: "/dashboard/copilot", icon: Sparkles, labelKey: "nav_copilot", label: "AI Copilot" },
      { href: "/dashboard/orders", icon: ShoppingBag, labelKey: "nav_orders", label: "Orders", badgeKey: "orders" },
      { href: "/dashboard/customers", icon: Users, labelKey: "nav_customers", label: "Customers" },
      { href: "/dashboard/notifications", icon: Bell, labelKey: "nav_notifications", label: "Notifications" },
    ],
  },
  {
    sectionKey: "nav_section_commerce",
    section: "Commerce",
    links: [
      { href: "/dashboard/products", icon: Package, labelKey: "nav_products", label: "Products" },
      { href: "/dashboard/abandoned-carts", icon: ShoppingCart, labelKey: "nav_abandoned_carts", label: "Abandoned Carts" },
      { href: "/dashboard/coupons", icon: Tag, labelKey: "nav_coupons", label: "Coupons" },
      { href: "/dashboard/shipping", icon: Truck, labelKey: "nav_shipping", label: "Shipping" },
      { href: "/dashboard/stores", icon: Store, labelKey: "nav_stores", label: "Stores" },
      { href: "/dashboard/reviews", icon: Star, labelKey: "nav_reviews", label: "Reviews" },
      { href: "/dashboard/subscriptions", icon: RefreshCw, labelKey: "nav_subscriptions", label: "Subscriptions" },
    ],
  },
  {
    sectionKey: "nav_section_ai",
    section: "AI & Automation",
    links: [
      { href: "/dashboard/ai-operations", icon: BarChart3, labelKey: "nav_ai_operations", label: "AI Operations" },
      { href: "/dashboard/ai-safety", icon: Shield, labelKey: "nav_ai_safety", label: "AI Safety & Quality" },
      { href: "/dashboard/ai-personality", icon: Sparkles, labelKey: "nav_ai_personality", label: "AI Personality" },
      { href: "/dashboard/flows", icon: Zap, labelKey: "nav_flows", label: "Flow Builder" },
      { href: "/dashboard/automation", icon: Bot, labelKey: "nav_automation", label: "Automation" },
      { href: "/dashboard/social-selling", icon: MessageCircle, labelKey: "nav_social_selling", label: "Social Selling" },
      { href: "/dashboard/creative-studio", icon: Sparkles, labelKey: "nav_creative_studio", label: "Creative Studio" },
    ],
  },
  {
    sectionKey: "nav_section_growth",
    section: "Growth",
    links: [
      { href: "/dashboard/analytics", icon: BarChart3, labelKey: "nav_analytics", label: "Analytics" },
      { href: "/dashboard/campaigns", icon: Megaphone, labelKey: "nav_campaigns", label: "Campaigns" },
      { href: "/dashboard/segments", icon: Target, labelKey: "nav_segments", label: "Segments" },
      { href: "/dashboard/ab-tests", icon: FlaskConical, labelKey: "nav_ab_tests", label: "A/B Tests" },
      { href: "/dashboard/referrals", icon: Gift, labelKey: "nav_referrals", label: "Referrals" },
      { href: "/dashboard/whatsapp-catalog", icon: Smartphone, labelKey: "nav_wa_catalog", label: "WA Catalog" },
      { href: "/dashboard/tasks", icon: CheckSquare, labelKey: "nav_tasks", label: "Tasks" },
    ],
  },
  {
    sectionKey: "nav_section_settings",
    section: "Settings",
    links: [
      { href: "/dashboard/settings", icon: Settings, labelKey: "nav_settings", label: "Settings" },
      { href: "/dashboard/webhooks", icon: Webhook, labelKey: "nav_webhooks", label: "Webhooks" },
      { href: "/dashboard/billing", icon: CreditCard, labelKey: "nav_billing", label: "Billing" },
    ],
  },
];

const adminLink = { href: "/admin", icon: Shield, label: "Admin Panel" };

const pageTitleKeys = {
  "/dashboard": "nav_dashboard",
  "/dashboard/copilot": "nav_copilot",
  "/dashboard/conversations": "nav_conversations",
  "/dashboard/orders": "nav_orders",
  "/dashboard/tasks": "nav_tasks",
  "/dashboard/notifications": "nav_notifications",
  "/dashboard/products": "nav_products",
  "/dashboard/customers": "nav_customers",
  "/dashboard/campaigns": "nav_campaigns",
  "/dashboard/segments": "nav_segments",
  "/dashboard/coupons": "nav_coupons",
  "/dashboard/subscriptions": "nav_subscriptions",
  "/dashboard/analytics": "nav_analytics",
  "/dashboard/settings": "nav_settings",
  "/dashboard/billing": "nav_billing",
  "/dashboard/automation": "nav_automation",
  "/dashboard/flows": "nav_flows",
  "/dashboard/abandoned-carts": "nav_abandoned_carts",
  "/dashboard/webhooks": "nav_webhooks",
  "/dashboard/ai-personality": "nav_ai_personality",
  "/dashboard/ai-safety": "nav_ai_safety",
  "/dashboard/ai-operations": "nav_ai_operations",
  "/dashboard/social-selling": "nav_social_selling",
  "/dashboard/creative-studio": "nav_creative_studio",
  "/dashboard/ab-tests": "nav_ab_tests",
  "/dashboard/whatsapp-catalog": "nav_wa_catalog",
  "/dashboard/referrals": "nav_referrals",
  "/dashboard/stores": "nav_stores",
  "/dashboard/shipping": "nav_shipping",
  "/dashboard/reviews": "nav_reviews",
};

export default function DashboardLayout({ children }) {
  return (
    <StoreProvider>
      <EffectiveAccountProvider>
        <ToastProvider>
          <ConfirmProvider>
            <DashboardShell>{children}</DashboardShell>
          </ConfirmProvider>
        </ToastProvider>
      </EffectiveAccountProvider>
    </StoreProvider>
  );
}

function DashboardShell({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const { isMobile } = useDevice();
  const { effectiveAccountId } = useEffectiveAccount();
  const { lang, setLang, t } = useLanguage();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState({});
  const [user, setUser] = useState(null);
  const [accountStatus, setAccountStatus] = useState(null);
  const { isAdmin: isAdminUser } = useAdminAuth();
  const [sidebarBadges, setSidebarBadges] = useState({ conversations: 0, orders: 0 });
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [showSearch, setShowSearch] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [showMobileSearch, setShowMobileSearch] = useState(false);
  const searchRef = useRef(null);

  const currentTitle =
    pathname === "/dashboard/ai-operations"
      ? t("nav_ai_operations", "AI Operations")
      : t(pageTitleKeys[pathname] || "nav_dashboard", "Dashboard");

  useEffect(() => {
    const supabase = createClient();

    const getUser = async () => {
      try {
        const { data: { user }, error } = await supabase.auth.getUser();
        if (error || !user) {
          router.replace(`/login?redirect=${encodeURIComponent(pathname || "/dashboard")}`);
          return;
        }
        setUser(user);
        const { data } = await supabase
          .from("accounts")
          .select("plan, plan_status, subscription_ends_at, trial_ends_at, logo_url, business_name")
          .eq("id", user.id)
          .single();
        if (data) setAccountStatus(data);
      } catch {
        router.replace("/login");
      }
    };

    getUser();

    // Listen for auth changes
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT" || !session?.user) {
        setUser(null);
        if (event === "SIGNED_OUT") router.replace("/login");
      } else {
        setUser(session.user);
      }
    });

    return () => subscription.unsubscribe();
  }, [router, pathname]);

  // Fetch sidebar badges (unread conversations + pending orders) using effectiveAccountId
  useEffect(() => {
    if (!user) return;
    const acctId = effectiveAccountId || user.id;
    const supabase = createClient();

    const fetchBadges = async () => {
      try {
        const [convRes, orderRes] = await Promise.all([
          supabase.from("conversations").select("id", { count: "exact", head: true }).eq("account_id", acctId).in("status", ["new", "open"]),
          supabase.from("orders").select("id", { count: "exact", head: true }).eq("account_id", acctId).in("status", ["pending", "confirmed"]),
        ]);
        setSidebarBadges({
          conversations: convRes.count || 0,
          orders: orderRes.count || 0,
        });
      } catch (e) {
        // Silently fail — badges are nice-to-have
      }
    };

    fetchBadges();
    const interval = setInterval(fetchBadges, 30000);
    return () => clearInterval(interval);
  }, [user, effectiveAccountId]);

  // Global search handler with deep-linking
  useEffect(() => {
    if (!user || !searchQuery.trim()) { setSearchResults([]); return; }
    const acctId = effectiveAccountId || user.id;
    const supabase = createClient();
    const q = searchQuery.trim();

    const doSearch = async () => {
      try {
        const [convRes, orderRes, prodRes, custRes] = await Promise.all([
          supabase.from("conversations").select("id, status, channel, customer:customers(name)").eq("account_id", acctId).ilike("customer.name", `%${q}%`).limit(3),
          supabase.from("orders").select("id, order_number, status, total, currency").eq("account_id", acctId).ilike("order_number", `%${q}%`).limit(3),
          supabase.from("products").select("id, name, price, category").eq("account_id", acctId).ilike("name", `%${q}%`).limit(3),
          supabase.from("customers").select("id, name, email, channel").eq("account_id", acctId).ilike("name", `%${q}%`).limit(3),
        ]);

        const results = [];
        if (convRes.data?.length) results.push(...convRes.data.map(c => ({ type: "Conversation", label: c.customer?.name || c.id, sub: c.channel, href: `/dashboard/conversations?id=${c.id}` })));
        if (orderRes.data?.length) results.push(...orderRes.data.map(o => ({ type: "Order", label: o.order_number || o.id, sub: `${o.status} · ${o.total} ${o.currency || "EGP"}`, href: "/dashboard/orders" })));
        if (prodRes.data?.length) results.push(...prodRes.data.map(p => ({ type: "Product", label: p.name, sub: `${p.category || "General"} · ${p.price}`, href: "/dashboard/products" })));
        if (custRes.data?.length) results.push(...custRes.data.map(c => ({ type: "Customer", label: c.name, sub: c.email || c.channel, href: `/dashboard/customers/${c.id}` })));
        setSearchResults(results.slice(0, 8));
      } catch (e) {
        setSearchResults([]);
      }
    };

    const debounce = setTimeout(doSearch, 300);
    return () => clearTimeout(debounce);
  }, [user, effectiveAccountId, searchQuery]);

  // Close search panel on outside click
  useEffect(() => {
    const handler = (e) => {
      if (searchRef.current && !searchRef.current.contains(e.target)) setShowSearch(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const handleLogout = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    router.push("/login");
    router.refresh();
  };

  // Get initials & logo for avatar
  const [logoFailed, setLogoFailed] = useState(false);
  const displayBusinessName =
    accountStatus?.business_name ||
    user?.user_metadata?.business_name ||
    user?.user_metadata?.full_name ||
    "My Store";
  const businessLogoUrl = !logoFailed ? accountStatus?.logo_url || null : null;
  const userName = displayBusinessName || user?.email || "User";
  const initials = userName.split(" ").map((n) => n[0]).join("").toUpperCase().slice(0, 2);

  const isExpired = accountStatus?.plan_status === "expired" || (accountStatus?.subscription_ends_at && new Date(accountStatus.subscription_ends_at) < new Date());
  const isLockedOut = isExpired && pathname !== "/dashboard/billing";

  // Trial Logic
  let trialDaysLeft = null;
  let isTrialExpired = false;
  if (accountStatus?.plan === "starter" && accountStatus?.trial_ends_at) {
    const trialEnd = new Date(accountStatus.trial_ends_at);
    const now = new Date();
    if (trialEnd > now) {
      trialDaysLeft = Math.ceil((trialEnd - now) / (1000 * 60 * 60 * 24));
    } else {
      isTrialExpired = true;
    }
  }

  return (
    <>
    <ServiceWorkerRegistration />
    <PushSubscriptionManager />
    <CommandPalette />
    <KeyboardShortcutsHelp />
    <ActionToastContainer />
    <DashboardAnimations />
    <div className={`dashboard-layout${isMobile ? " mobile-layout" : ""}`}>
      {/* Sidebar — only on desktop / tablet */}
      {!isMobile && (
        <aside className={`sidebar ${sidebarOpen ? "open" : ""}`}>
          <div className="sidebar-header">
            <Link href="/" className="sidebar-logo">
              <img src="/logo.png" alt="Sellora" style={{ width: 28, height: 28, borderRadius: 6 }} />
              <span>
                Sell<span className="text-gradient-static">ora</span>
              </span>
            </Link>
            <button
              className="sidebar-close"
              onClick={() => setSidebarOpen(false)}
            >
              <X size={18} />
            </button>
          </div>

          <nav className="sidebar-nav">
            {sidebarLinks.map((section, i) => {
              const isCollapsed = collapsedSections[section.section];
              const hasActiveLink = section.links.some(l => pathname === l.href);
              return (
              <div className="sidebar-section" key={i}>
                <button
                  onClick={() => setCollapsedSections(prev => ({ ...prev, [section.section]: !prev[section.section] }))}
                  className="sidebar-section-title"
                  style={{
                    display: "flex", alignItems: "center", justifyContent: "space-between",
                    cursor: "pointer", background: "none", border: "none",
                    width: "100%", textAlign: "left", padding: "8px 12px",
                    color: "var(--text-tertiary)", fontSize: 10, fontWeight: 700,
                    textTransform: "uppercase", letterSpacing: 1,
                  }}
                >
                  <span>{t(section.sectionKey, section.section)}</span>
                  <ChevronDown
                    size={12}
                    style={{
                      transition: "transform 0.2s ease",
                      transform: isCollapsed ? "rotate(-90deg)" : "rotate(0deg)",
                    }}
                  />
                </button>
                {!isCollapsed && (
                  <>
                    {section.links.map((link) => {
                      const Icon = link.icon;
                      const isActive = pathname === link.href;
                      return (
                        <Link
                          key={link.href}
                          href={link.href}
                          className={`sidebar-link ${isActive ? "active" : ""}`}
                          onClick={() => setSidebarOpen(false)}
                        >
                          <span className="sidebar-link-icon">
                            <Icon size={18} />
                          </span>
                          {t(link.labelKey, link.label)}
                          {link.badgeKey && sidebarBadges[link.badgeKey] > 0 && (
                            <span className="sidebar-link-badge">{sidebarBadges[link.badgeKey]}</span>
                          )}
                        </Link>
                      );
                    })}
                  </>
                )}
              </div>
              );
            })}
            {/* Admin Panel Link - only visible to admin users */}
            {isAdminUser && (
              <div className="sidebar-section">
                <div className="sidebar-section-title">Admin</div>
                <Link
                  href={adminLink.href}
                  className={`sidebar-link ${pathname?.startsWith("/admin") ? "active" : ""}`}
                  style={{ color: "var(--accent-orange)" }}
                  onClick={() => setSidebarOpen(false)}
                >
                  <span className="sidebar-link-icon">
                    <Shield size={18} />
                  </span>
                  {adminLink.label}
                </Link>
              </div>
            )}
          </nav>

          <div className="sidebar-footer" style={{ display: "flex", flexDirection: "column", gap: 8, padding: "12px 12px 10px" }}>
            {/* Row 1: Business Logo + Name + Email */}
            <div className="sidebar-user" style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0, padding: "4px 2px" }}>
              <div
                className="sidebar-user-avatar"
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 9,
                  flexShrink: 0,
                  overflow: "hidden",
                  background: businessLogoUrl ? "var(--bg-tertiary)" : "var(--accent-gradient)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {businessLogoUrl ? (
                  <img
                    src={businessLogoUrl}
                    alt={displayBusinessName}
                    onError={() => setLogoFailed(true)}
                    style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                  />
                ) : (
                  initials
                )}
              </div>
              <div className="sidebar-user-info" style={{ minWidth: 0, flex: 1 }}>
                <div
                  className="sidebar-user-name"
                  style={{ fontSize: 12.5, fontWeight: 600, lineHeight: 1.25, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  title={displayBusinessName}
                >
                  {displayBusinessName}
                </div>
                <div
                  className="sidebar-user-plan"
                  style={{ fontSize: 11, color: "var(--text-tertiary)", lineHeight: 1.3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                  title={user?.email || "Free Trial"}
                >
                  {user?.email || "Free Trial"}
                </div>
              </div>
            </div>

            {/* Row 2: Single clean control bar (EN/AR/FR + Theme + Log Out) */}
            <div style={{ display: "flex", alignItems: "center", gap: 6, width: "100%" }}>
              <div
                role="group"
                aria-label="Language"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 2,
                  padding: 2,
                  borderRadius: 8,
                  background: "var(--bg-tertiary)",
                  border: "1px solid var(--border-subtle)",
                  flexShrink: 0,
                }}
              >
                {[
                  { code: "en", label: "EN" },
                  { code: "ar", label: "AR" },
                  { code: "fr", label: "FR" },
                ].map((item) => {
                  const active = lang === item.code;
                  return (
                    <button
                      key={item.code}
                      type="button"
                      onClick={() => setLang(item.code)}
                      style={{
                        border: "none",
                        borderRadius: 6,
                        padding: "3px 6px",
                        fontSize: 10.5,
                        fontWeight: 700,
                        letterSpacing: "0.02em",
                        cursor: "pointer",
                        background: active ? "var(--bg-card)" : "transparent",
                        color: active ? "var(--text-primary)" : "var(--text-tertiary)",
                        boxShadow: active ? "0 1px 2px rgba(0,0,0,0.25)" : "none",
                        transition: "all 0.15s ease",
                      }}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <ThemeToggle size={28} />

              <button
                type="button"
                onClick={handleLogout}
                className="sidebar-logout-btn"
                style={{
                  marginLeft: "auto",
                  height: 28,
                  padding: "0 9px",
                  borderRadius: 7,
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 5,
                  fontSize: 11.5,
                  fontWeight: 600,
                  background: "rgba(255, 255, 255, 0.04)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  flexShrink: 0,
                }}
                title={t("nav_logout", "Log Out")}
              >
                <LogOut size={13} />
                <span>{t("nav_logout", "Log Out")}</span>
              </button>
            </div>

            {/* Social Media Links */}
            <div style={{ display: "flex", justifyContent: "center", gap: 14, paddingTop: 6, borderTop: "1px solid var(--border-subtle)" }}>
              <a
                href="https://www.instagram.com/shop__sellora"
                target="_blank"
                rel="noopener noreferrer"
                title="Follow @shop__sellora on Instagram"
                style={{ color: "var(--text-tertiary)", transition: "color 0.2s", padding: 4 }}
              >
                <Instagram size={16} />
              </a>
              <a
                href="https://www.facebook.com/share/18t7DvEseA/"
                target="_blank"
                rel="noopener noreferrer"
                title="Follow Sellora on Facebook"
                style={{ color: "var(--text-tertiary)", transition: "color 0.2s", padding: 4 }}
              >
                <Facebook size={16} />
              </a>
            </div>
          </div>
        </aside>
      )}

      {/* Mobile overlay for sidebar — only needed on tablet */}
      {!isMobile && (
        <div
          className={`sidebar-overlay ${sidebarOpen ? "visible" : ""}`}
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* Main content */}
      <main className="dashboard-main">
        {/* Trial Banner */}
        {accountStatus?.plan === "starter" && (trialDaysLeft !== null || isTrialExpired) && (
          <div className="trial-banner" style={{
            background: isTrialExpired ? "var(--accent-orange)" : "var(--accent-primary-light)",
            color: "white", padding: "10px 20px", display: "flex", alignItems: "center", justifyContent: "center",
            gap: "var(--space-md)", fontSize: "var(--font-size-sm)", fontWeight: 600, zIndex: 10,
            flexWrap: "wrap"
          }}>
            {isTrialExpired ? (
              <>
                <Megaphone size={16} />
                Your 14-day free trial has expired. You are currently on the restricted Starter plan.
                <button className="btn btn-secondary btn-sm" style={{ background: "white", color: "var(--accent-orange)", marginLeft: "var(--space-sm)", border: "none" }} onClick={() => router.push("/dashboard/billing")}>Upgrade Now</button>
              </>
            ) : (
              <>
                <Clock size={16} />
                You have {trialDaysLeft} days left in your Pro trial.
                <button className="btn btn-secondary btn-sm" style={{ background: "white", color: "var(--accent-primary)", marginLeft: "var(--space-sm)", border: "none" }} onClick={() => router.push("/dashboard/billing")}>View Plans</button>
              </>
            )}
          </div>
        )}

        {/* Topbar — mobile vs desktop */}
        <header className={`topbar${isMobile ? " mobile-topbar" : ""}`}>
          <div className="topbar-left">
            {isMobile ? (
              /* Mobile: show logo + title */
              <>
                <Link href="/dashboard" className="topbar-logo-mobile">
                  <img src="/logo.png" alt="Sellora" style={{ width: 28, height: 28, borderRadius: 6 }} />
                </Link>
                <h1 className="topbar-title">{currentTitle}</h1>
              </>
            ) : (
              /* Desktop: show hamburger + title */
              <>
                <button
                  className="topbar-mobile-toggle"
                  onClick={() => setSidebarOpen(true)}
                >
                  <Menu size={20} />
                </button>
                <h1 className="topbar-title">{currentTitle}</h1>
              </>
            )}
          </div>

          {/* Desktop search */}
          {!isMobile && (
            <div className="topbar-search" ref={searchRef} style={{ position: "relative" }}>
              <Search size={16} className="topbar-search-icon" />
              <input
                type="text"
                className="topbar-search-input"
                placeholder="Search... (Press ⌘K for commands)"
                id="dashboard-search"
                value={searchQuery}
                onChange={(e) => { setSearchQuery(e.target.value); setShowSearch(true); }}
                onFocus={() => setShowSearch(true)}
              />
              <kbd style={{
                position: "absolute", right: 10, top: "50%", transform: "translateY(-50%)",
                padding: "2px 6px", borderRadius: 4, fontSize: 10,
                background: "rgba(255,255,255,0.06)", color: "rgba(255,255,255,0.3)",
                pointerEvents: "none",
              }}>⌘K</kbd>
              {showSearch && searchQuery.trim() && (
                <div style={{
                  position: "absolute", top: "100%", left: 0, right: 0, zIndex: 100,
                  background: "var(--bg-elevated)", borderRadius: "0 0 12px 12px",
                  boxShadow: "var(--shadow-lg)", border: "1px solid var(--border)",
                  borderTop: "none", maxHeight: 320, overflowY: "auto"
                }}>
                  {searchResults.length === 0 ? (
                    <div style={{ padding: 16, color: "var(--text-tertiary)", fontSize: 13 }}>No results found</div>
                  ) : searchResults.map((r, i) => (
                    <button key={i} onClick={() => { router.push(r.href); setShowSearch(false); setSearchQuery(""); }} style={{
                      display: "flex", alignItems: "center", gap: 12, width: "100%", padding: "10px 16px",
                      background: "none", border: "none", cursor: "pointer", color: "var(--text-primary)",
                      textAlign: "left", fontSize: 13,
                    }}>
                      <span style={{ fontSize: 10, fontWeight: 700, color: "var(--accent-primary)", minWidth: 80 }}>{r.type}</span>
                      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{highlightText(r.label, searchQuery)}</span>
                      <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>{r.sub}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="topbar-right">
            {!isMobile && <StoreSwitcher />}
            {isMobile && (
              <button
                type="button"
                className="topbar-btn"
                title={t("common_search", "Search")}
                aria-label="Search"
                onClick={() => setShowMobileSearch(true)}
              >
                <Search size={18} />
              </button>
            )}
            <button className="topbar-btn" id="topbar-ai" title="Sellora Agent" onClick={() => router.push("/dashboard/copilot")}>
              <Bot size={18} />
            </button>
            <div style={{ position: "relative" }}>
              <NotificationBell />
            </div>
            {!isMobile && (
              <div style={{ position: "relative" }}>
                <button className="topbar-btn topbar-help-btn" id="topbar-help" title="Help & Support" onClick={() => setHelpOpen(!helpOpen)}>
                  <HelpCircle size={18} />
                </button>
                {helpOpen && (
                  <div style={{
                    position: "absolute", right: 0, top: "100%", marginTop: 8, width: 280,
                    background: "var(--bg-card)", border: "1px solid var(--border-subtle)",
                    borderRadius: "var(--radius-md)", boxShadow: "0 8px 32px rgba(0,0,0,0.3)",
                    padding: "var(--space-lg)", zIndex: 1000,
                  }}>
                    <div style={{ fontWeight: 600, marginBottom: "var(--space-md)" }}>Help & Support</div>
                    <a href="mailto:support@sellora.com" style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0", color: "var(--text-secondary)", fontSize: "var(--font-size-sm)", textDecoration: "none" }}>
                      <MessageCircle size={14} /> support@sellora.com
                    </a>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0", color: "var(--text-secondary)", fontSize: "var(--font-size-sm)" }}>
                      <Bot size={14} /> Use the AI Copilot (purple button)
                    </div>
                    <Link href="/dashboard/webhooks" onClick={() => setHelpOpen(false)} style={{ display: "flex", alignItems: "center", gap: 8, padding: "8px 0", color: "var(--text-secondary)", fontSize: "var(--font-size-sm)", textDecoration: "none" }}>
                      <Settings size={14} /> Webhook Integrations
                    </Link>
                  </div>
                )}
              </div>
            )}
            <button className="topbar-btn topbar-search-toggle" title="Search" onClick={() => setShowMobileSearch(true)}>
              <Search size={18} />
            </button>
          </div>
        </header>

        {/* Page content */}
        <div className="page-content" style={{ position: "relative" }}>
          {isLockedOut && (
            <div style={{
              position: "absolute", top: 0, left: 0, right: 0, bottom: 0,
              background: "rgba(0, 0, 0, 0.4)", backdropFilter: "blur(4px)",
              zIndex: 50, display: "flex", alignItems: "flex-start", justifyContent: "center", paddingTop: "10vh"
            }}>
              <div className="glass-card" style={{ padding: "var(--space-2xl)", maxWidth: 400, textAlign: "center", boxShadow: "var(--shadow-glow)" }}>
                <div style={{ width: 64, height: 64, borderRadius: "50%", background: "rgba(255, 82, 82, 0.1)", color: "var(--accent-red)", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto var(--space-lg)" }}>
                  <CreditCard size={32} />
                </div>
                <h2 style={{ marginBottom: "var(--space-md)" }}>Subscription Expired</h2>
                <p style={{ color: "var(--text-secondary)", marginBottom: "var(--space-xl)" }}>
                  Your platform access has been temporarily paused. Please upgrade your plan to unlock your dashboard and continue processing messages.
                </p>
                <button className="btn btn-primary" style={{ width: "100%" }} onClick={() => router.push('/dashboard/billing')}>
                  Upgrade Now
                </button>
              </div>
            </div>
          )}
          <PageTransition>
          <div style={{ 
            pointerEvents: isLockedOut ? "none" : "auto", 
            userSelect: isLockedOut ? "none" : "auto", 
            filter: isLockedOut ? "blur(3px) grayscale(50%)" : "none",
            opacity: isLockedOut ? 0.7 : 1,
            transition: "all 0.3s ease" 
          }}>
            {children}
          </div>
          </PageTransition>
        </div>
      </main>

      {/* Mobile Search Overlay */}
      {showMobileSearch && (
        <div className="topbar-search-mobile open">
          <div style={{ display: "flex", alignItems: "center", gap: 12, padding: "16px", borderBottom: "1px solid var(--border)" }}>
            <Search size={18} style={{ color: "var(--text-tertiary)", flexShrink: 0 }} />
            <input
              type="text"
              placeholder="Search conversations, orders, products..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              autoFocus
              style={{ flex: 1, background: "none", border: "none", outline: "none", fontSize: "var(--font-size-md)", color: "var(--text-primary)" }}
            />
            <button
              onClick={() => { setShowMobileSearch(false); setSearchQuery(""); }}
              style={{ background: "none", border: "none", cursor: "pointer", color: "var(--text-tertiary)", padding: 4 }}
            >
              <X size={20} />
            </button>
          </div>
          {searchQuery.trim() && (
            <div style={{ padding: "8px 0", maxHeight: "calc(100vh - 80px)", overflowY: "auto" }}>
              {searchResults.length === 0 ? (
                <div style={{ padding: "16px", color: "var(--text-tertiary)", fontSize: "var(--font-size-sm)" }}>No results found</div>
              ) : searchResults.map((r, i) => (
                <button key={i} onClick={() => { router.push(r.href); setShowMobileSearch(false); setSearchQuery(""); }} style={{
                  display: "flex", alignItems: "center", gap: 12, width: "100%", padding: "10px 16px",
                  background: "none", border: "none", cursor: "pointer", color: "var(--text-primary)",
                  textAlign: "left", fontSize: "var(--font-size-sm)"
                }}>
                  <span style={{ fontSize: 10, fontWeight: 700, color: "var(--accent-primary)", minWidth: 80 }}>{r.type}</span>
                  <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{highlightText(r.label, searchQuery)}</span>
                  <span style={{ fontSize: 11, color: "var(--text-tertiary)" }}>{r.sub}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Copilot Assistant Panel (hidden on /dashboard/copilot to avoid overlapping the prompt composer) */}
      {!pathname?.startsWith("/dashboard/copilot") && <CopilotPanel />}

      {/* PWA Install Prompt */}
      <InstallPrompt />

      {/* Mobile Bottom Navigation */}
      {isMobile && <BottomNav sidebarBadges={sidebarBadges} />}
    </div>
    </>
  );
}
