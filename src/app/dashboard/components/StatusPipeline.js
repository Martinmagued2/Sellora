"use client";

import { Check, X, Loader2, RotateCcw } from "lucide-react";

/**
 * StatusPipeline — visual order status progression pipeline.
 * Shows Pending → Confirmed → Processing → Shipped → Delivered as connected stages.
 * Click any stage to advance or revert. Cancelled / Returned show distinct badges.
 *
 * Uses theme-aware CSS classes (.status-pipeline-*) so Dark Mode and Bright Mode
 * both maintain crisp contrast for active, completed, upcoming, and cancelled states.
 */
const STAGES = [
  { key: "pending", label: "Pending", colorVar: "var(--order-stage-pending, #F8A532)" },
  { key: "confirmed", label: "Confirmed", colorVar: "var(--order-stage-confirmed, #5865F2)" },
  { key: "processing", label: "Processing", colorVar: "var(--order-stage-processing, #8B5CF6)" },
  { key: "shipped", label: "Shipped", colorVar: "var(--order-stage-shipped, #00B8D9)" },
  { key: "delivered", label: "Delivered", colorVar: "var(--order-stage-delivered, #3BA55C)" },
];

export default function StatusPipeline({ status, onAdvance, size = "sm", loading }) {
  const normalizedStatus = String(status || "pending").toLowerCase();

  if (normalizedStatus === "cancelled") {
    return (
      <span
        className={`status-pipeline-badge is-cancelled size-${size}`}
        role="status"
        aria-label="Order status: Cancelled"
      >
        <X size={size === "sm" ? 12 : 14} strokeWidth={2.5} />
        <span>Cancelled</span>
      </span>
    );
  }

  if (normalizedStatus === "returned") {
    return (
      <span
        className={`status-pipeline-badge is-returned size-${size}`}
        role="status"
        aria-label="Order status: Returned"
      >
        <RotateCcw size={size === "sm" ? 11 : 13} strokeWidth={2.3} />
        <span>Returned</span>
      </span>
    );
  }

  const currentIdx = Math.max(
    0,
    STAGES.findIndex((s) => s.key === normalizedStatus)
  );
  const dotSize = size === "sm" ? 20 : size === "md" ? 26 : 34;
  const lineWidth = size === "sm" ? 14 : size === "md" ? 20 : 28;

  return (
    <div
      className={`status-pipeline size-${size}`}
      role="group"
      aria-label={`Order status: ${STAGES[currentIdx]?.label || normalizedStatus}`}
    >
      {STAGES.map((stage, idx) => {
        const isCompleted = idx < currentIdx;
        const isCurrent = idx === currentIdx;
        const state = isCompleted ? "completed" : isCurrent ? "current" : "upcoming";
        const canSelect = Boolean(onAdvance && idx !== currentIdx && !loading);

        return (
          <div key={stage.key} className="status-pipeline-step">
            <button
              type="button"
              className={`status-pipeline-dot is-${state}${canSelect ? " is-interactive" : ""}`}
              data-stage={stage.key}
              data-state={state}
              onClick={(e) => {
                e.stopPropagation();
                if (canSelect) onAdvance(stage.key);
              }}
              disabled={!canSelect}
              aria-label={
                canSelect
                  ? idx < currentIdx
                    ? `Revert order to ${stage.label}`
                    : `Move order to ${stage.label}`
                  : `${stage.label} (current)`
              }
              title={
                canSelect
                  ? idx < currentIdx
                    ? `Revert to ${stage.label}`
                    : `Move to ${stage.label}`
                  : stage.label
              }
              style={{
                width: dotSize,
                height: dotSize,
                "--stage-color": stage.colorVar,
              }}
            >
              {loading && isCurrent ? (
                <Loader2
                  size={Math.round(dotSize * 0.55)}
                  style={{ color: stage.colorVar, animation: "spin 0.8s linear infinite" }}
                />
              ) : isCompleted ? (
                <Check size={Math.round(dotSize * 0.55)} color="#FFFFFF" strokeWidth={3} />
              ) : isCurrent ? (
                <span
                  className="status-pipeline-core"
                  style={{
                    width: Math.round(dotSize * 0.38),
                    height: Math.round(dotSize * 0.38),
                    background: stage.colorVar,
                  }}
                />
              ) : null}
            </button>

            {(size === "lg" || isCurrent) && (
              <span
                className={`status-pipeline-label is-${state}`}
                style={isCurrent ? { color: stage.colorVar } : undefined}
              >
                {stage.label}
              </span>
            )}

            {idx < STAGES.length - 1 && (
              <div
                className={`status-pipeline-line ${idx < currentIdx ? "is-completed" : "is-upcoming"}`}
                style={{
                  width: lineWidth,
                  "--stage-next-color": STAGES[idx + 1].colorVar,
                }}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
