/**
 * Shared Currency, Number, and Date Formatting Utilities
 *
 * Driven by merchant workspace currency (default EGP) and active UI language (en | ar | fr).
 * Avoids hardcoding "$" or "EGP" across components and supports global expansion.
 */

const LOCALE_MAP = {
  en: "en-US",
  ar: "ar-EG",
  fr: "fr-FR",
};

export const SUPPORTED_CURRENCIES = ["EGP", "USD", "EUR", "SAR", "AED", "GBP", "KWD", "QAR", "MAD"];

export function getLocale(lang = "en") {
  return LOCALE_MAP[lang] || "en-US";
}

export function formatCurrency(amount, currency = "EGP", lang = "en") {
  const num = Number(amount);
  const safeNum = Number.isFinite(num) ? num : 0;
  const code = (currency || "EGP").toUpperCase();
  const locale = getLocale(lang);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      maximumFractionDigits: safeNum % 1 === 0 ? 0 : 2,
    }).format(safeNum);
  } catch {
    return `${safeNum.toLocaleString(locale)} ${code}`;
  }
}

export function formatNumber(value, lang = "en") {
  const num = Number(value);
  if (!Number.isFinite(num)) return "0";
  return new Intl.NumberFormat(getLocale(lang)).format(num);
}

export function formatDate(dateInput, lang = "en", options = {}) {
  if (!dateInput) return "—";
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(getLocale(lang), {
      year: "numeric",
      month: "short",
      day: "numeric",
      ...options,
    }).format(d);
  } catch {
    return d.toLocaleDateString();
  }
}
