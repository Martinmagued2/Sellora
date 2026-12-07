/**
 * Safe Cross-Channel Customer Identity Matching
 *
 * Normalizes phone numbers (E.164-like digits) and emails so customers contacting
 * a merchant on WhatsApp, Instagram, Facebook Messenger, or Telegram can be matched
 * safely without accidental merges on generic names or empty values.
 */

export function normalizePhone(phone) {
  if (!phone || typeof phone !== "string") return null;
  const digits = phone.replace(/[^\d]/g, "");
  if (digits.length < 7 || digits.length > 15) return null;
  // Normalize Egyptian local format 01XXXXXXXXX -> 201XXXXXXXXX
  if (digits.length === 11 && digits.startsWith("01")) {
    return `20${digits.slice(1)}`;
  }
  return digits;
}

export function normalizeEmail(email) {
  if (!email || typeof email !== "string") return null;
  const trimmed = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Find an existing customer record within the same workspace using safe high-confidence identifiers:
 * 1. Exact (channel + platform_id) match
 * 2. Normalized phone match (if valid >= 7 digits)
 * 3. Normalized email match (if valid email)
 *
 * Never merges solely on display name (prevents false merges for common names).
 */
export function findMatchingCustomer(existingCustomers = [], incoming = {}) {
  if (!Array.isArray(existingCustomers) || existingCustomers.length === 0) return null;

  const platformId = incoming.platform_id ? String(incoming.platform_id).trim() : null;
  const channel = incoming.channel ? String(incoming.channel).toLowerCase() : null;
  const normPhone = normalizePhone(incoming.phone);
  const normEmail = normalizeEmail(incoming.email);

  // 1. Exact channel + platform_id
  if (platformId && channel) {
    const exact = existingCustomers.find(
      (c) =>
        String(c.platform_id || "").trim() === platformId &&
        String(c.channel || c.platform || "").toLowerCase() === channel
    );
    if (exact) return { customer: exact, matchedBy: "platform_id" };
  }

  // 2. Normalized phone
  if (normPhone) {
    const byPhone = existingCustomers.find((c) => normalizePhone(c.phone) === normPhone);
    if (byPhone) return { customer: byPhone, matchedBy: "phone" };
  }

  // 3. Normalized email
  if (normEmail) {
    const byEmail = existingCustomers.find((c) => normalizeEmail(c.email) === normEmail);
    if (byEmail) return { customer: byEmail, matchedBy: "email" };
  }

  return null;
}
