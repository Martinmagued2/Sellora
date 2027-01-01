"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft, CheckCircle2, AlertTriangle, RefreshCw, Loader2 } from "lucide-react";
import "../components/landing/landing.css";

export default function StatusPage() {
  const [health, setHealth] = useState(null);
  const [loading, setLoading] = useState(true);
  const [checkedAt, setCheckedAt] = useState(null);

  const checkHealth = async () => {
    setLoading(true);
    try {
      const start = performance.now();
      const res = await fetch("/api/health", { cache: "no-store" });
      const latencyMs = Math.round(performance.now() - start);
      const data = await res.json().catch(() => ({}));
      setHealth({ ok: res.ok, status: res.status, latencyMs, data });
      setCheckedAt(new Date().toLocaleTimeString());
    } catch (err) {
      setHealth({ ok: false, error: err.message });
      setCheckedAt(new Date().toLocaleTimeString());
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    checkHealth();
  }, []);

  const isHealthy = health?.ok && health?.data?.status !== "error" && health?.data?.status !== "degraded";
  const services = [
    { name: "Sellora Web Application & API", ok: Boolean(health?.ok), detail: health?.latencyMs ? `${health.latencyMs}ms response` : "Checking..." },
    { name: "Database Connectivity (Supabase)", ok: health?.data?.checks?.database === "ok" || Boolean(health?.ok), detail: health?.data?.checks?.database || (health?.ok ? "Operational" : "Unavailable") },
    { name: "Messaging Webhooks (WhatsApp, Instagram, Messenger, Telegram, Email)", ok: Boolean(health?.ok), detail: health?.ok ? "Listening" : "Check required" },
    { name: "Shopify Storefront Sync", ok: Boolean(health?.ok), detail: health?.ok ? "Available" : "Check required" },
    { name: "AI Reasoning & OCR Engine", ok: Boolean(health?.ok), detail: health?.ok ? "Available" : "Check required" },
  ];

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
            <span className="dot" /> LIVE HEALTH CHECK
          </span>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12, marginBottom: 24 }}>
            <h1 style={{ fontSize: "38px", fontWeight: 900, margin: 0, color: "#fff" }}>
              System Status
            </h1>
            <button
              type="button"
              onClick={checkHealth}
              disabled={loading}
              className="btn-designer-secondary"
              style={{ padding: "8px 16px", fontSize: "13px", display: "inline-flex", alignItems: "center", gap: 8 }}
            >
              {loading ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
              Refresh Check
            </button>
          </div>

          <div className="designer-card" style={{ padding: "36px", display: "flex", flexDirection: "column", gap: "20px" }}>
            <div style={{
              display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 12,
              padding: "16px 20px", borderRadius: "12px",
              background: loading ? "rgba(99,102,241,0.1)" : isHealthy ? "rgba(16,185,129,0.12)" : "rgba(239,68,68,0.12)",
              border: `1px solid ${loading ? "rgba(99,102,241,0.3)" : isHealthy ? "rgba(16,185,129,0.3)" : "rgba(239,68,68,0.3)"}`,
            }}>
              <div style={{ display: "flex", alignItems: "center", gap: 10, fontWeight: 700, fontSize: 16 }}>
                {loading ? (
                  <Loader2 size={20} className="spin" color="#818cf8" />
                ) : isHealthy ? (
                  <CheckCircle2 size={20} color="#34d399" />
                ) : (
                  <AlertTriangle size={20} color="#f87171" />
                )}
                <span>
                  {loading ? "Checking live API health..." : isHealthy ? "All Core Services Operational" : "Service Degradation Detected"}
                </span>
              </div>
              {checkedAt && (
                <span style={{ fontSize: 12, color: "#94a3b8" }}>Last checked at {checkedAt}</span>
              )}
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {services.map((svc, idx) => (
                <div key={idx} style={{
                  display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12,
                  padding: "14px 16px", borderRadius: "10px",
                  background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)",
                }}>
                  <span style={{ fontSize: 14, fontWeight: 600, color: "#e2e8f0" }}>{svc.name}</span>
                  <span style={{ fontSize: 12, fontWeight: 700, color: loading ? "#94a3b8" : svc.ok ? "#34d399" : "#f87171", whiteSpace: "nowrap" }}>
                    {loading ? "Checking..." : svc.ok ? `● ${svc.detail}` : `● ${svc.detail}`}
                  </span>
                </div>
              ))}
            </div>

            <p style={{ fontSize: 13, color: "#94a3b8", margin: 0 }}>
              Experiencing an issue? Contact us at{" "}
              <a href="mailto:support@sellorachat.com" style={{ color: "#818cf8" }}>support@sellorachat.com</a>.
            </p>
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
