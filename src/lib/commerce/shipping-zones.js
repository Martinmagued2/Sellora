/**
 * Egyptian Governorate & Zone Shipping Fee Resolver
 *
 * Recognizes Egyptian cities, districts, and governorates in English, Arabic,
 * and Franco-Arabic (e.g., "El rehab new cairo", "التجمع الخامس", "Smouha Alex",
 * "المنصورة", "أسيوط") and computes authoritative delivery fees using the
 * merchant's configured `settings.shipping_zones` + `free_shipping_threshold`.
 */

export const DEFAULT_EGYPT_ZONES = [
  {
    key: "cairo_giza",
    label: "Cairo & Giza",
    labelAr: "القاهرة والجيزة",
    defaultFee: 60,
    patterns: [
      /\b(cairo|giza|new\s*cairo|5th\s*settlement|fifth\s*settlement|tagamo3|tagamoa|rehab|madinaty|maadi|nasr\s*city|heliopolis|masr\s*el\s*gedida|zamalek|dokki|mohandessin|mohandseen|agouza|haram|faisal|october|6\s*oct|6th\s*of\s*october|sheikh\s*zayed|zayed|shorouk|obour|badr|mokattam|helwan|shubra|shoubra|ain\s*shams|abbassia|hadayek|kattameya|katameya)\b/i,
      /(القاهرة|القاهره|الجيزة|الجيزه|التجمع|الرحاب|مدينتي|مدينتى|المعادي|المعادى|مدينة\s*نصر|مصر\s*الجديدة|الزمالك|الدقي|المهندسين|العجوزة|الهرم|فيصل|أكتوبر|اكتوبر|الشيخ\s*زايد|زايد|الشروق|العبور|المقطم|حلوان|شبرا|عين\s*شمس|القطامية)/,
    ],
  },
  {
    key: "alexandria",
    label: "Alexandria",
    labelAr: "الإسكندرية",
    defaultFee: 75,
    patterns: [
      /\b(alex|alexandria|eskendereya|iskandariya|smouha|gleem|stanley|miami|sidi\s*gaber|sidi\s*bishr|montaza|agami|borg\s*el\s*arab|roushdy|kafr\s*abdo|san\s*stefano|louran|laurent|mandara)\b/i,
      /(الإسكندرية|الاسكندرية|اسكندرية|إسكندرية|سموحة|سموحه|سيدي\s*جابر|سيدي\s*بشر|المنتزه|العجمي|برج\s*العرب|ميامي|ستانلي|كفر\s*عبده|سان\s*ستيفانو)/,
    ],
  },
  {
    key: "delta_canal",
    label: "Delta & Suez Canal",
    labelAr: "الدلتا والقناة",
    defaultFee: 85,
    patterns: [
      /\b(mansoura|mansora|tanta|zagazig|za2azi2|damanhour|damanhur|damietta|domiat|kafr\s*el\s*sheikh|shebin|shibin|banha|benha|qalyubia|qalyub|sharkia|sharqia|dakahlia|gharbia|monufia|beheira|ismailia|suez|port\s*said|portsaid|10th\s*of\s*ramadan|mahalla|mehallah|mit\s*ghamr)\b/i,
      /(المنصورة|المنصوره|طنطا|الزقازيق|دمنهور|دمياط|كفر\s*الشيخ|شبين\s*الكوم|بنها|القليوبية|الشرقية|الدقهلية|الغربية|المنوفية|البحيرة|الإسماعيلية|الاسماعيلية|السويس|بورسعيد|العاشر\s*من\s*رمضان|المحلة|ميت\s*غمر)/,
    ],
  },
  {
    key: "upper_redsea",
    label: "Upper Egypt, Red Sea & Sinai",
    labelAr: "الصعيد والبحر الأحمر وسيناء",
    defaultFee: 105,
    patterns: [
      /\b(fayoum|fayum|beni\s*suef|minya|menya|assiut|asyut|sohag|qena|luxor|aswan|hurghada|ghardaqa|gouna|el\s*gouna|sharm|dahab|marsa\s*matrouh|matrouh|sahel|north\s*coast|new\s*valley|wadi\s*el\s*gedid|sinai|arish|safaga|marsa\s*alam)\b/i,
      /(الفيوم|بني\s*سويف|المنيا|أسيوط|اسيوط|سوهاج|قنا|الأقصر|الاقصر|أسوان|اسوان|الغردقة|الغردقه|الجونة|شرم\s*الشيخ|دهب|مطروح|الساحل|الوادي\s*الجديد|سيناء|العريش|سفاجا|مرسى\s*علم)/,
    ],
  },
];

/**
 * Identify the Egyptian shipping zone from a free-text customer address.
 */
export function detectEgyptShippingZone(address = "") {
  const text = String(address || "").trim();
  if (!text) return null;
  for (const zone of DEFAULT_EGYPT_ZONES) {
    if (zone.patterns.some((re) => re.test(text))) {
      return {
        key: zone.key,
        label: zone.label,
        labelAr: zone.labelAr,
      };
    }
  }
  return null;
}

/**
 * Normalize merchant-configured shipping zones from `account.settings`.
 * Returns a clean map `{ cairo_giza, alexandria, delta_canal, upper_redsea }` or null if none configured.
 */
export function getConfiguredShippingZones(settings = {}) {
  const zones = settings?.shipping_zones;
  if (!zones || typeof zones !== "object") return null;

  const normalized = {};
  let hasAny = false;
  for (const def of DEFAULT_EGYPT_ZONES) {
    const raw = zones[def.key];
    if (raw !== undefined && raw !== null && raw !== "" && Number.isFinite(Number(raw)) && Number(raw) >= 0) {
      normalized[def.key] = Number(raw);
      hasAny = true;
    }
  }
  return hasAny ? normalized : null;
}

/**
 * Calculate the authoritative shipping fee for an order given address, subtotal, and merchant settings.
 */
export function resolveShippingQuote({ address = "", subtotal = 0, settings = {}, fallbackFee = 0 } = {}) {
  const freeThreshold = Number(settings?.free_shipping_threshold ?? 0) || 0;
  const baseFallback = Number(settings?.shipping_fee ?? fallbackFee ?? 0) || 0;
  const configuredZones = getConfiguredShippingZones(settings);
  const detectedZone = detectEgyptShippingZone(address);

  // Free shipping threshold wins when met
  if (freeThreshold > 0 && Number(subtotal) >= freeThreshold) {
    return {
      shippingFee: 0,
      isFreeShipping: true,
      zoneKey: detectedZone?.key || null,
      zoneLabel: detectedZone?.label || null,
      freeShippingThreshold: freeThreshold,
    };
  }

  // Use zone-specific fee if merchant configured it and address matched that zone
  if (configuredZones && detectedZone && configuredZones[detectedZone.key] !== undefined) {
    return {
      shippingFee: configuredZones[detectedZone.key],
      isFreeShipping: false,
      zoneKey: detectedZone.key,
      zoneLabel: detectedZone.label,
      freeShippingThreshold: freeThreshold,
    };
  }

  return {
    shippingFee: baseFallback,
    isFreeShipping: baseFallback === 0,
    zoneKey: detectedZone?.key || null,
    zoneLabel: detectedZone?.label || null,
    freeShippingThreshold: freeThreshold,
  };
}

/**
 * Format configured shipping zones into a concise AI prompt summary.
 */
export function formatShippingZonesForPrompt(settings = {}, currency = "EGP") {
  const configuredZones = getConfiguredShippingZones(settings);
  const freeThreshold = Number(settings?.free_shipping_threshold ?? 0) || 0;
  const fallbackFee = Number(settings?.shipping_fee ?? 0) || 0;

  if (!configuredZones && fallbackFee <= 0 && freeThreshold <= 0) return "";

  const lines = [];
  if (configuredZones) {
    const parts = DEFAULT_EGYPT_ZONES.filter((z) => configuredZones[z.key] !== undefined).map(
      (z) => `${z.label} (${z.labelAr}): ${configuredZones[z.key]} ${currency}`
    );
    if (parts.length > 0) {
      lines.push(`• Governorate Shipping Zones: ${parts.join(" | ")}`);
    }
  }
  if (fallbackFee > 0) {
    lines.push(`• Standard / Other Governorates Shipping Fee: ${fallbackFee} ${currency}`);
  }
  if (freeThreshold > 0) {
    lines.push(`• Free Shipping Threshold: Orders >= ${freeThreshold} ${currency} ship FREE.`);
  }
  return lines.join("\n");
}
