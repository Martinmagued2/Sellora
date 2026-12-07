"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  MessageCircle,
  ShoppingBag,
  Package,
  MoreHorizontal,
  Users,
  BarChart3,
  Settings,
  CreditCard,
  Megaphone,
  Bot,
  Bell,
  Tag,
  ShoppingCart,
  Target,
  Webhook,
  Sparkles,
  Gift,
  FlaskConical,
  Smartphone,
  Store,
  Truck,
  X,
  LogOut,
  Shield,
  Star,
  CheckSquare,
  RefreshCw,
  Zap,
  Globe,
} from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { useAdminAuth } from "@/lib/use-admin-auth";
import { useLanguage } from "@/lib/i18n/LanguageContext";
import ThemeToggle from "./ThemeToggle";
import StoreSwitcher from "./StoreSwitcher";

/* Clean 5-tab mobile dock: 4 core destinations + More */
const mainNavItems = [
  { href: "/dashboard", icon: LayoutDashboard, labelKey: "nav_dashboard", label: "Home" },
  { href: "/dashboard/conversations", icon: MessageCircle, labelKey: "nav_conversations", label: "Inbox", badgeKey: "conversations" },
  { href: "/dashboard/copilot", icon: Sparkles, labelKey: "nav_copilot", label: "Copilot" },
  { href: "/dashboard/orders", icon: ShoppingBag, labelKey: "nav_orders", label: "Orders", badgeKey: "orders" },
];

const moreNavSections = [
  {
    sectionKey: "nav_section_commerce",
    section: "Commerce",
    items: [
      { href: "/dashboard/products", icon: Package, labelKey: "nav_products", label: "Products" },
      { href: "/dashboard/customers", icon: Users, labelKey: "nav_customers", label: "Customers" },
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
    items: [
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
    items: [
      { href: "/dashboard/analytics", icon: BarChart3, labelKey: "nav_analytics", label: "Analytics" },
      { href: "/dashboard/campaigns", icon: Megaphone, labelKey: "nav_campaigns", label: "Campaigns" },
      { href: "/dashboard/segments", icon: Target, labelKey: "nav_segments", label: "Segments" },
      { href: "/dashboard/ab-tests", icon: FlaskConical, labelKey: "nav_ab_tests", label: "A/B Tests" },
      { href: "/dashboard/referrals", icon: Gift, labelKey: "nav_referrals", label: "Referrals" },
      { href: "/dashboard/whatsapp-catalog", icon: Smartphone, labelKey: "nav_wa_catalog", label: "WA Catalog" },
      { href: "/dashboard/tasks", icon: CheckSquare, labelKey: "nav_tasks", label: "Tasks" },
      { href: "/dashboard/notifications", icon: Bell, labelKey: "nav_notifications", label: "Notifications" },
    ],
  },
  {
    sectionKey: "nav_section_settings",
    section: "Settings",
    items: [
      { href: "/dashboard/settings", icon: Settings, labelKey: "nav_settings", label: "Settings" },
      { href: "/dashboard/webhooks", icon: Webhook, labelKey: "nav_webhooks", label: "Webhooks" },
      { href: "/dashboard/billing", icon: CreditCard, labelKey: "nav_billing", label: "Billing" },
    ],
  },
];

export default function BottomNav({ sidebarBadges }) {
  const pathname = usePathname();
  const [moreOpen, setMoreOpen] = useState(false);
  const { isAdmin: isAdminUser } = useAdminAuth();
  const { lang, setLang, t } = useLanguage();

  const handleLogout = async () => {
    const supabase = createClient();
    await supabase.auth.signOut();
    window.location.href = "/login";
  };

  return (
    <>
      {/* 5-Tab Native-Style Bottom Dock */}
      <nav className="bottom-nav" aria-label="Mobile Navigation">
        {mainNavItems.map((item) => {
          const Icon = item.icon;
          const isActive = pathname === item.href;
          const badge = item.badgeKey && sidebarBadges?.[item.badgeKey] > 0
            ? sidebarBadges[item.badgeKey]
            : 0;

          return (
            <Link
              key={item.href}
              href={item.href}
              className={`bottom-nav-item ${isActive ? "active" : ""}`}
            >
              <span className="bottom-nav-icon-wrapper">
                <Icon size={20} strokeWidth={isActive ? 2.4 : 1.8} />
                {badge > 0 && (
                  <span className="bottom-nav-badge">{badge > 99 ? "99+" : badge}</span>
                )}
              </span>
              <span className="bottom-nav-label">{t(item.labelKey, item.label)}</span>
            </Link>
          );
        })}

        <button
          type="button"
          className={`bottom-nav-item ${moreOpen ? "active" : ""}`}
          onClick={() => setMoreOpen(true)}
          aria-label="Open menu"
        >
          <span className="bottom-nav-icon-wrapper">
            <MoreHorizontal size={20} strokeWidth={moreOpen ? 2.4 : 1.8} />
          </span>
          <span className="bottom-nav-label">More</span>
        </button>
      </nav>

      {/* Bottom Sheet Menu Overlay */}
      {moreOpen && (
        <div className="more-menu-overlay" onClick={() => setMoreOpen(false)}>
          <div className="more-menu-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="more-menu-handle" aria-hidden="true" />
            <div className="more-menu-header">
              <h3>Menu</h3>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <div style={{ display: "inline-flex", alignItems: "center", gap: 4, background: "var(--bg-glass)", border: "1px solid var(--border-subtle)", borderRadius: 8, padding: "2px 6px" }}>
                  <Globe size={13} style={{ color: "var(--text-tertiary)" }} />
                  <select
                    aria-label="Language"
                    value={lang}
                    onChange={(e) => setLang(e.target.value)}
                    style={{
                      background: "transparent",
                      border: "none",
                      color: "var(--text-primary)",
                      fontSize: 12,
                      fontWeight: 600,
                      padding: "4px 2px",
                      outline: "none",
                    }}
                  >
                    <option value="en">EN</option>
                    <option value="ar">AR</option>
                    <option value="fr">FR</option>
                  </select>
                </div>
                <ThemeToggle />
                <button type="button" className="more-menu-close" onClick={() => setMoreOpen(false)} aria-label="Close menu">
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* Store Switcher Strip on Mobile */}
            <div style={{ padding: "10px var(--space-lg) 0" }}>
              <StoreSwitcher />
            </div>

            <div className="more-menu-scroll">
              {moreNavSections.map((section, i) => (
                <div key={i} className="more-menu-section">
                  <div className="more-menu-section-title">{t(section.sectionKey, section.section)}</div>
                  <div className="more-menu-grid">
                    {section.items.map((item) => {
                      const Icon = item.icon;
                      const isActive = pathname === item.href;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          className={`more-menu-item ${isActive ? "active" : ""}`}
                          onClick={() => setMoreOpen(false)}
                        >
                          <span className="more-menu-item-icon">
                            <Icon size={18} />
                          </span>
                          <span className="more-menu-item-label">{t(item.labelKey, item.label)}</span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              ))}

              {isAdminUser && (
                <div className="more-menu-section">
                  <div className="more-menu-section-title">Admin</div>
                  <div className="more-menu-grid">
                    <Link
                      href="/admin"
                      className="more-menu-item"
                      onClick={() => setMoreOpen(false)}
                      style={{ color: "var(--accent-orange)" }}
                    >
                      <span className="more-menu-item-icon">
                        <Shield size={18} />
                      </span>
                      <span className="more-menu-item-label">Admin Panel</span>
                    </Link>
                  </div>
                </div>
              )}
            </div>

            <div className="more-menu-footer">
              <button type="button" className="more-menu-logout" onClick={handleLogout}>
                <LogOut size={16} />
                <span>{t("nav_logout", "Log Out")}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
