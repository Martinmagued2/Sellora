"use client";

import React from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import MarkdownProse from "../components/MarkdownProse";
import "../components/landing/landing.css";

const SECURITY_MD = `Sellora employs a multi-layered, defense-in-depth security architecture to protect your workspace, connected channels, and customer data.

### 1. Optional Per-Session Two-Factor Authentication (TOTP 2FA)
Merchants can enable TOTP Two-Factor Authentication (compatible with Google Authenticator, Authy, and 1Password) in Settings → Security. When enabled, Sellora enforces per-session cryptographic verification across both dashboard pages and authenticated API endpoints, with single-use backup codes and replay protection.

### 2. Cryptographic Webhook Verification & Token Encryption
- Incoming webhooks from Meta (WhatsApp, Instagram, Messenger), Shopify, Stripe, Telegram, and inbound Email are verified using HMAC cryptographic signatures or per-account secret tokens before processing.
- Stored channel access tokens (Meta, WhatsApp, Shopify, Telegram) are encrypted at rest using AES-256-GCM.

### 3. Strict Row-Level Security (RLS) & Audit Logging
- Database access is scoped per workspace using Supabase Row-Level Security (RLS) policies and privileged column protections.
- Critical workspace actions—including login events, team role updates, and security settings changes—are logged to an audit trail.

To report a security vulnerability responsibly, contact [support@sellorachat.com](mailto:support@sellorachat.com).`;

export default function Page() {
  return (
    <div style={{ background: "#08080a", color: "#fff", minHeight: "100vh", fontFamily: "'Inter', sans-serif" }}>
      <header style={{ borderBottom: "1px solid rgba(255,255,255,0.08)", background: "rgba(8,8,10,0.8)", backdropFilter: "blur(16px)", position: "sticky", top: 0, zIndex: 100 }}>
        <div className="landing-container" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", height: "72px" }}>
          <Link href="/" style={{ display: "flex", alignItems: "center", gap: "10px", color: "#fff", textDecoration: "none", fontWeight: 800, fontSize: "18px" }}>
            <Image src="/logo.png" alt="Sellora" width={32} height={32} style={{ width: 32, height: 32, borderRadius: 8 }} />
            <span>Sellora</span>
          </Link>
          <Link href="/" style={{ color: "#94a3b8", textDecoration: "none", fontSize: "14px", display: "flex", alignItems: "center", gap: "6px" }}>
            <ArrowLeft size={16} /> Back to Home
          </Link>
        </div>
      </header>

      <main className="landing-container" style={{ padding: "80px 24px" }}>
        <div style={{ maxWidth: "860px", margin: "0 auto" }}>
          <span className="designer-badge" style={{ marginBottom: "16px" }}>
            <span className="dot" /> WORKSPACE PROTECTION &amp; TOTP 2FA
          </span>
          <h1 style={{ fontSize: "38px", fontWeight: 900, margin: "0 0 24px", color: "#fff" }}>
            Security &amp; Workspace Architecture
          </h1>
          <div className="designer-card" style={{ padding: "44px" }}>
            <MarkdownProse content={SECURITY_MD} />
          </div>
          <div style={{ marginTop: "40px", textAlign: "center", display: "flex", justifyContent: "center", gap: "16px", flexWrap: "wrap" }}>
            <Link href="/signup" className="btn-designer-primary" style={{ textDecoration: "none" }}>
              Start 14-Day Free Trial →
            </Link>
            <Link href="/" className="btn-designer-secondary" style={{ textDecoration: "none" }}>
              Return to Homepage
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
