"use client";

import React, { useState, useEffect, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { Star, Check, Send, Loader2, ArrowLeft, ShieldCheck, LogIn, AlertCircle } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import "../components/landing/landing.css";

function ReviewPortalContent() {
  const params = useSearchParams();
  const orderId = params.get("order");
  const productId = params.get("product");

  // If arrived with ?order=..., customer is reviewing a merchant's product order.
  // Otherwise, a verified Sellora business is leaving a review about Sellora!
  const isMerchantMode = !orderId;

  const [authChecked, setAuthChecked] = useState(!isMerchantMode);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [existingReview, setExistingReview] = useState(null);

  const [rating, setRating] = useState(5);
  const [hoverRating, setHoverRating] = useState(0);
  const [name, setName] = useState("");
  const [role, setRole] = useState("");
  const [storeName, setStoreName] = useState("");
  const [reviewText, setReviewText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (!isMerchantMode) return;
    let active = true;
    const supabase = createClient();

    supabase.auth.getUser().then(async ({ data: { user } }) => {
      if (!active) return;
      if (!user) {
        setIsLoggedIn(false);
        setAuthChecked(true);
        return;
      }
      setIsLoggedIn(true);
      setName((prev) => prev || user.user_metadata?.full_name || "");
      try {
        const res = await fetch("/api/platform-reviews?mine=1");
        if (res.ok) {
          const data = await res.json();
          if (!active) return;
          if (data.myReview) {
            setExistingReview(data.myReview);
            setRating(data.myReview.rating || 5);
            setName(data.myReview.author_name || "");
            setRole(data.myReview.author_role || "");
            setStoreName(data.myReview.store_name || data.businessName || "");
            setReviewText(data.myReview.review_text || "");
          } else if (data.businessName) {
            setStoreName(data.businessName);
          }
        }
      } catch {
        // non-fatal
      } finally {
        if (active) setAuthChecked(true);
      }
    }).catch(() => {
      if (active) setAuthChecked(true);
    });

    return () => {
      active = false;
    };
  }, [isMerchantMode]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setErrorMsg("");
    if (!name.trim() || !reviewText.trim()) return;
    setSubmitting(true);

    try {
      if (isMerchantMode) {
        const res = await fetch("/api/platform-reviews", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            rating,
            author_name: name.trim(),
            author_role: role.trim(),
            store_name: storeName.trim(),
            review_text: reviewText.trim(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setErrorMsg(data.error || "Could not submit your review. Please check all fields and try again.");
          setSubmitting(false);
          return;
        }
        setExistingReview(data.review || null);
        setSubmitted(true);
      } else {
        const res = await fetch("/api/reviews", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            order_id: orderId,
            product_id: productId || undefined,
            rating,
            title: `${rating}-star review`,
            body: reviewText.trim(),
            customer_name: name.trim(),
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setErrorMsg(data.error || "Could not submit your product review. Please check your order link.");
          setSubmitting(false);
          return;
        }
        setSubmitted(true);
      }
    } catch {
      setErrorMsg("Network error while submitting your review. Please try again.");
    } finally {
      setSubmitting(false);
    }
  };

  if (submitted) {
    return (
      <div className="designer-card" style={{ maxWidth: "600px", margin: "60px auto", padding: "48px", textAlign: "center" }}>
        <div style={{ width: "64px", height: "64px", borderRadius: "50%", background: "rgba(16, 185, 129, 0.2)", color: "#34d399", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px" }}>
          <Check size={32} />
        </div>
        <h2 style={{ fontSize: "28px", fontWeight: 800, color: "#fff", marginBottom: "12px" }}>
          Thank You for Your Review!
        </h2>
        <p style={{ fontSize: "15px", color: "#94a3b8", lineHeight: 1.6, marginBottom: "32px" }}>
          {isMerchantMode
            ? "Your verified business review has been saved and queued for approval. Once approved, it will appear live on the Sellora homepage."
            : "Your product review has been submitted to the store and will appear on the product page shortly."}
        </p>
        <div style={{ display: "flex", justifyContent: "center", gap: "12px", flexWrap: "wrap" }}>
          <Link href="/" className="btn-designer-primary" style={{ textDecoration: "none" }}>
            Return to Sellora Homepage
          </Link>
          {isMerchantMode && (
            <Link href="/dashboard" className="btn-designer-secondary" style={{ textDecoration: "none" }}>
              Go to Dashboard
            </Link>
          )}
        </div>
      </div>
    );
  }

  if (isMerchantMode && !authChecked) {
    return (
      <div style={{ textAlign: "center", padding: "80px 24px", color: "#94a3b8" }}>
        <Loader2 size={28} className="spin" style={{ margin: "0 auto 12px", color: "#818cf8" }} />
        <div>Checking your Sellora account...</div>
      </div>
    );
  }

  if (isMerchantMode && !isLoggedIn) {
    return (
      <div className="designer-card" style={{ maxWidth: "600px", margin: "60px auto", padding: "48px", textAlign: "center" }}>
        <div style={{ width: "60px", height: "60px", borderRadius: "16px", background: "rgba(99, 102, 241, 0.16)", color: "#818cf8", display: "flex", alignItems: "center", justifyContent: "center", margin: "0 auto 20px", border: "1px solid rgba(99,102,241,0.3)" }}>
          <ShieldCheck size={28} />
        </div>
        <span className="designer-badge" style={{ marginBottom: "14px" }}>
          <span className="dot" /> VERIFIED BUSINESS REVIEWS ONLY
        </span>
        <h1 style={{ fontSize: "30px", fontWeight: 900, color: "#fff", margin: "0 0 12px" }}>
          Leave a Review for Sellora
        </h1>
        <p style={{ fontSize: "15px", color: "#94a3b8", lineHeight: 1.65, marginBottom: "28px" }}>
          To keep every review on our homepage 100% authentic, only signed-in Sellora businesses can submit or edit a review. Sign in to share your experience.
        </p>
        <div style={{ display: "flex", justifyContent: "center", gap: "12px", flexWrap: "wrap" }}>
          <Link href="/login?redirect=/review" className="btn-designer-primary" style={{ textDecoration: "none", display: "inline-flex", alignItems: "center", gap: 8 }}>
            <LogIn size={16} /> Log In to Write a Review
          </Link>
          <Link href="/signup" className="btn-designer-secondary" style={{ textDecoration: "none" }}>
            Start 14-Day Free Trial
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: "700px", margin: "40px auto" }}>
      <div style={{ textAlign: "center", marginBottom: "36px" }}>
        <span className="designer-badge" style={{ marginBottom: "16px" }}>
          <span className="dot" /> {isMerchantMode ? "VERIFIED BUSINESS REVIEW PORTAL" : "VERIFIED PURCHASE REVIEW"}
        </span>
        <h1 style={{ fontSize: "36px", fontWeight: 900, color: "#fff", margin: "0 0 12px" }}>
          {isMerchantMode ? "Share Your Business Experience" : `Review Order #${orderId}`}
        </h1>
        <p style={{ fontSize: "15px", color: "#94a3b8", lineHeight: 1.6 }}>
          {isMerchantMode
            ? "Your honest rating and feedback help other social commerce merchants understand how Sellora works in practice. Approved reviews are displayed directly on our homepage."
            : "Let the merchant and other shoppers know about your order experience."}
        </p>
        {isMerchantMode && existingReview && (
          <div style={{ marginTop: "14px", display: "inline-flex", alignItems: "center", gap: 8, padding: "6px 14px", borderRadius: 20, fontSize: 12, fontWeight: 700, background: existingReview.status === "approved" ? "rgba(16,185,129,0.15)" : "rgba(99,102,241,0.15)", color: existingReview.status === "approved" ? "#34d399" : "#a5b4fc", border: `1px solid ${existingReview.status === "approved" ? "rgba(16,185,129,0.3)" : "rgba(99,102,241,0.3)"}` }}>
            Status: {existingReview.status === "approved" ? "Published on Homepage" : existingReview.status === "rejected" ? "Needs Update" : "Pending Moderation"} — Updating below will re-submit for review
          </div>
        )}
      </div>

      <form onSubmit={handleSubmit} className="designer-card" style={{ padding: "40px", display: "flex", flexDirection: "column", gap: "24px" }}>
        {errorMsg && (
          <div style={{ padding: "12px 16px", borderRadius: 10, background: "rgba(239, 68, 68, 0.12)", border: "1px solid rgba(239, 68, 68, 0.3)", color: "#f87171", fontSize: 13, display: "flex", alignItems: "center", gap: 8 }}>
            <AlertCircle size={16} style={{ flexShrink: 0 }} />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Star Rating Selector */}
        <div style={{ textAlign: "center", paddingBottom: "16px", borderBottom: "1px solid rgba(255,255,255,0.08)" }}>
          <label style={{ fontSize: "13px", fontWeight: 700, color: "#cbd5e1", display: "block", marginBottom: "12px", textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Select Your Overall Rating
          </label>
          <div style={{ display: "flex", justifyContent: "center", gap: "10px" }}>
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                aria-label={`Rate ${star} out of 5`}
                onClick={() => setRating(star)}
                onMouseEnter={() => setHoverRating(star)}
                onMouseLeave={() => setHoverRating(0)}
                style={{
                  background: "transparent",
                  border: "none",
                  cursor: "pointer",
                  padding: "4px",
                  transition: "transform 0.15s ease",
                  transform: (hoverRating || rating) >= star ? "scale(1.2)" : "scale(1)",
                }}
              >
                <Star
                  size={36}
                  fill={(hoverRating || rating) >= star ? "#fbbf24" : "transparent"}
                  color={(hoverRating || rating) >= star ? "#fbbf24" : "#475569"}
                />
              </button>
            ))}
          </div>
          <div style={{ fontSize: "12px", color: "#818cf8", fontWeight: 700, marginTop: "8px" }}>
            {rating}.0 / 5.0 Stars
          </div>
        </div>

        {/* Inputs Grid */}
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "16px" }}>
          <div>
            <label style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1", display: "block", marginBottom: "6px" }}>
              Your Full Name *
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Ahmed Mahmoud"
              style={{ width: "100%", padding: "12px 14px", borderRadius: "10px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.12)", color: "#fff", fontSize: "14px", outline: "none" }}
            />
          </div>
          <div>
            <label style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1", display: "block", marginBottom: "6px" }}>
              {isMerchantMode ? "Your Role / Title *" : "Phone Number or Email (optional)"}
            </label>
            <input
              type="text"
              required={isMerchantMode}
              maxLength={100}
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder={isMerchantMode ? "e.g. Founder & Store Manager" : "e.g. +20 109..."}
              style={{ width: "100%", padding: "12px 14px", borderRadius: "10px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.12)", color: "#fff", fontSize: "14px", outline: "none" }}
            />
          </div>
        </div>

        {isMerchantMode && (
          <div>
            <label style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1", display: "block", marginBottom: "6px" }}>
              Business / Store Name *
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={120}
              value={storeName}
              onChange={(e) => setStoreName(e.target.value)}
              placeholder="e.g. Cairo Kicks"
              style={{ width: "100%", padding: "12px 14px", borderRadius: "10px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.12)", color: "#fff", fontSize: "14px", outline: "none" }}
            />
          </div>
        )}

        {/* Review Text Area */}
        <div>
          <label style={{ fontSize: "12px", fontWeight: 700, color: "#cbd5e1", display: "block", marginBottom: "6px" }}>
            {isMerchantMode ? "How has Sellora helped your business? *" : "Your Review *"}
          </label>
          <textarea
            required
            minLength={15}
            maxLength={1200}
            rows={5}
            value={reviewText}
            onChange={(e) => setReviewText(e.target.value)}
            placeholder={
              isMerchantMode
                ? "e.g. Having WhatsApp, Instagram, and Messenger in one inbox with AI replies and order tracking saved our team hours every week..."
                : "Tell us what you liked about the product quality and delivery..."
            }
            style={{ width: "100%", padding: "14px", borderRadius: "10px", background: "rgba(0,0,0,0.4)", border: "1px solid rgba(255,255,255,0.12)", color: "#fff", fontSize: "14px", outline: "none", lineHeight: 1.6, resize: "vertical" }}
          />
        </div>

        {/* Submit */}
        <button
          type="submit"
          disabled={submitting}
          className="btn-designer-primary"
          style={{ width: "100%", padding: "16px", fontSize: "15px" }}
        >
          {submitting ? (
            <span style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" }}>
              <Loader2 className="animate-spin" size={18} /> Submitting Review...
            </span>
          ) : (
            <span style={{ display: "flex", alignItems: "center", justifyContent: "center", gap: "8px" }}>
              <Send size={18} /> {isMerchantMode ? (existingReview ? "Update Business Review" : "Submit Business Review") : "Publish Order Review"}
            </span>
          )}
        </button>

        <div style={{ fontSize: "12px", color: "#64748b", textAlign: "center", display: "flex", alignItems: "center", justifyContent: "center", gap: "6px" }}>
          <ShieldCheck size={14} color="#10b981" /> 100% Authentic Verified Reviews • No fake quotes published
        </div>
      </form>
    </div>
  );
}

export default function ReviewPage() {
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

      <main className="landing-container" style={{ padding: "40px 24px 80px" }}>
        <Suspense fallback={<div style={{ textAlign: "center", padding: "60px", color: "#94a3b8" }}>Loading portal...</div>}>
          <ReviewPortalContent />
        </Suspense>
      </main>
    </div>
  );
}
