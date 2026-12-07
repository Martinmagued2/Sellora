"use client";

import { useState, useEffect, useRef } from "react";
import { ArrowUpRight, ArrowDownRight } from "lucide-react";

/**
 * AnimatedStatCard — stat card with count-up animation + sparkline.
 *
 * Props:
 *   label, value (number), formatFn (optional), icon, color, trend (number, %), sparkData (array of numbers)
 */
export default function AnimatedStatCard({ label, value = 0, formatFn, icon: Icon, color = "#5865F2", trend, sparkData = [] }) {
  const [displayValue, setDisplayValue] = useState(0);
  const [isVisible, setIsVisible] = useState(false);
  const ref = useRef(null);

  // Intersection observer to trigger animation when scrolled into view
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setIsVisible(true);
    }, { threshold: 0.1 });
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  // Count-up animation
  useEffect(() => {
    if (!isVisible) return;
    const duration = 800;
    const start = displayValue;
    const startTime = performance.now();
    let rafId;

    const animate = (currentTime) => {
      const elapsed = currentTime - startTime;
      const progress = Math.min(elapsed / duration, 1);
      // Ease-out cubic
      const eased = 1 - Math.pow(1 - progress, 3);
      const current = Math.round(start + (value - start) * eased);
      setDisplayValue(current);
      if (progress < 1) rafId = requestAnimationFrame(animate);
    };

    rafId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(rafId);
  }, [isVisible, value]);

  const formatted = formatFn ? formatFn(displayValue) : displayValue.toLocaleString();
  const trendUp = trend > 0;
  const trendDown = trend < 0;

  // Build sparkline path
  const sparkPath = buildSparkPath(sparkData, 100, 28);

  return (
    <div
      ref={ref}
      style={{
        background: "var(--bg-secondary)",
        border: "1px solid var(--border-subtle)",
        borderRadius: 12,
        padding: "18px 20px",
        position: "relative",
        transition: "border-color 150ms ease",
        cursor: "default",
      }}
    >
      {/* Header */}
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
        <span style={{ fontSize: 12.5, fontWeight: 500, color: "var(--text-tertiary)" }}>
          {label}
        </span>
        {trend !== undefined && trend !== 0 ? (
          <div style={{
            display: "inline-flex", alignItems: "center", gap: 2,
            fontSize: 11.5, fontWeight: 600, fontVariantNumeric: "tabular-nums",
            color: trendUp ? "var(--accent-green)" : "var(--accent-red)",
          }}>
            {trendUp ? <ArrowUpRight size={12} /> : <ArrowDownRight size={12} />}
            {Math.abs(trend)}%
          </div>
        ) : Icon ? (
          <Icon size={15} style={{ color: "var(--text-tertiary)", opacity: 0.7 }} />
        ) : null}
      </div>

      {/* Value */}
      <div style={{
        fontSize: 26, fontWeight: 600, letterSpacing: "-0.025em",
        fontVariantNumeric: "tabular-nums",
        color: "var(--text-primary)",
        lineHeight: 1.2,
      }}>
        {formatted}
      </div>

      {/* Sparkline */}
      {sparkData.length > 1 && (
        <svg width="100%" height="26" viewBox="0 0 100 28" preserveAspectRatio="none" style={{ marginTop: 10 }}>
          {sparkPath && (
            <path d={sparkPath} fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
          )}
        </svg>
      )}
    </div>
  );
}

function buildSparkPath(data, width, height) {
  if (!data || data.length < 2) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const step = width / (data.length - 1);

  return data
    .map((v, i) => {
      const x = i * step;
      const y = height - ((v - min) / range) * height * 0.8 - height * 0.1;
      return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");
}
