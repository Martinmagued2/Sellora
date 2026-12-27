/**
 * COD Fake-Order Shield — Risk Scoring & Blacklist Engine
 *
 * Protects Egyptian social-commerce merchants from high return / refusal rates
 * on Cash-on-Delivery orders without adding friction to legitimate buyers.
 */

const EGYPT_PHONE_RE = /^(?:\+?2?0)?1[0125]\d{8}$/;

export function normalizePhoneForRisk(phone = "") {
  const digits = String(phone || "").replace(/[^\d]/g, "");
  if (digits.startsWith("20") && digits.length === 12) return `0${digits.slice(2)}`;
  if (digits.startsWith("1") && digits.length === 10) return `0${digits}`;
  return digits;
}

/**
 * Evaluate COD risk score (0–100), risk level ("low" | "medium" | "high"),
 * structured human-readable reasons, and whether COD should be blocked in favor
 * of electronic prepayment (InstaPay / Mobile Wallet).
 */
export function evaluateCodRisk({
  customer = null,
  priorOrders = [],
  orderTotal = 0,
  shippingAddress = "",
  customerPhone = "",
  settings = {},
} = {}) {
  let score = 0;
  const reasons = [];

  const normalizedPhone = normalizePhoneForRisk(customerPhone || customer?.phone || "");
  const blacklistedPhones = Array.isArray(settings?.blacklisted_phones)
    ? settings.blacklisted_phones.map(normalizePhoneForRisk).filter(Boolean)
    : [];

  // 1. Explicit customer or phone blacklist -> immediate 100 / high risk / COD blocked
  if (
    customer?.is_blacklisted === true ||
    (normalizedPhone && blacklistedPhones.includes(normalizedPhone))
  ) {
    return {
      score: 100,
      level: "high",
      reasons: [
        customer?.blacklist_reason
          ? `Blacklisted customer: ${customer.blacklist_reason}`
          : "Customer or phone number is on the store blacklist",
      ],
      codBlocked: true,
      recommendedPayment: "prepaid_required",
    };
  }

  // 2. Historical cancellation / return patterns
  const orders = Array.isArray(priorOrders) ? priorOrders : [];
  const cancelledOrReturned = orders.filter((o) =>
    ["cancelled", "returned"].includes(String(o?.status || "").toLowerCase())
  ).length;
  const delivered = orders.filter((o) => String(o?.status || "").toLowerCase() === "delivered").length;

  if (cancelledOrReturned >= 2) {
    score += 55;
    reasons.push(`${cancelledOrReturned} previous cancelled or returned orders`);
  } else if (cancelledOrReturned === 1) {
    score += 25;
    reasons.push("1 previous cancelled or returned order");
  }

  // Poor delivery ratio on repeat buyers
  if (orders.length >= 2 && delivered === 0 && cancelledOrReturned >= 1) {
    score += 20;
    reasons.push("Zero completed deliveries across multiple orders");
  }

  // Loyalty trust discount for proven buyers
  if (delivered >= 2 && cancelledOrReturned === 0) {
    score = Math.max(0, score - 25);
  }

  // 3. Address & phone quality signals
  const cleanAddr = String(shippingAddress || "").trim();
  if (cleanAddr.length > 0 && cleanAddr.length < 10) {
    score += 20;
    reasons.push("Very short or incomplete delivery address");
  }
  if (normalizedPhone && !EGYPT_PHONE_RE.test(normalizedPhone) && normalizedPhone.length < 10) {
    score += 15;
    reasons.push("Unusual or incomplete phone number format");
  }

  // 4. First-time high-value COD order signal
  const highValueThreshold = Number(settings?.high_risk_cod_threshold ?? 2500) || 2500;
  if (delivered === 0 && Number(orderTotal) >= highValueThreshold) {
    score += 25;
    reasons.push(`First-time COD order above ${highValueThreshold} threshold`);
  }

  score = Math.min(100, Math.max(0, score));
  const level = score >= 60 ? "high" : score >= 30 ? "medium" : "low";
  const blockHighRiskCod = settings?.block_cod_for_high_risk === true;
  const codBlocked = level === "high" && blockHighRiskCod;

  return {
    score,
    level,
    reasons,
    codBlocked,
    recommendedPayment: codBlocked ? "prepaid_required" : "cod_ok",
  };
}
