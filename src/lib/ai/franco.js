/**
 * Egyptian Franco-Arabic Semantic Decoder & Search Expander
 *
 * Solves a critical real-world failure mode where smaller/multilingual LLMs
 * misread Egyptian Franco-Arabic transliterations (e.g., reading "zar2ah" [blue]
 * as "زارعة / jackets" or missing "gazma" [shoes] / "ma2asat" [sizes]).
 *
 * Used strictly as:
 *  1. Private comprehension hints in the AI system prompt (never echoed to customers)
 *  2. Deterministic search-term expansion in `search_products` / `recommend_products`
 *  3. Enhanced Franco sales/product intent recognition in the router
 */

/**
 * Glossary of common Egyptian Franco-Arabic words/roots mapped to:
 *  - meaning: concise bilingual meaning for LLM comprehension
 *  - searchTerms: English/Arabic catalog keywords for product/variant matching
 *  - kind: "product" | "color" | "commerce"
 */
const FRANCO_GLOSSARY = [
  // ─── Products & Apparel ───
  {
    regex: /\b(gazma|gazmah|gezam|gazm|kochi|kotshee|kotshi|kotshy|shooz|shuz)\b/gi,
    meaning: "shoes / footwear (حذاء / جزمة)",
    searchTerms: ["shoe", "shoes", "sneaker", "sneakers", "footwear"],
    kind: "product",
  },
  {
    regex: /\b(shanta|shantah|shonat|shantet|bagg)\b/gi,
    meaning: "bag / handbag (شنطة)",
    searchTerms: ["bag", "handbag", "leather bag", "silk bag"],
    kind: "product",
  },
  {
    regex: /\b(sa3a|sa3ah|sa3at|saa3a|saa3at)\b/gi,
    meaning: "watch / watches (ساعة / ساعات)",
    searchTerms: ["watch", "rolex"],
    kind: "product",
  },
  {
    regex: /\b(bantalon|bantaloon|bantalonat|bantaloonat|geens|jeens)\b/gi,
    meaning: "pants / jeans (بنطلون / جينز)",
    searchTerms: ["jeans", "denim", "pants", "trousers"],
    kind: "product",
  },
  {
    regex: /\b(amees|2amees|qamees|ameesat|tishert|teshert|t-?shert)\b/gi,
    meaning: "shirt / t-shirt (قميص / تيشرت)",
    searchTerms: ["shirt", "t-shirt", "tshirt"],
    kind: "product",
  },
  {
    regex: /\b(fostan|fostaan|fostanat|dressat)\b/gi,
    meaning: "dress (فستان)",
    searchTerms: ["dress"],
    kind: "product",
  },
  {
    regex: /\b(tar7a|tarha|tar7|esharp|esharb|skarv|skarf)\b/gi,
    meaning: "scarf (طرحة / سكارف)",
    searchTerms: ["scarf", "silk scarf"],
    kind: "product",
  },
  {
    regex: /\b(7ala2|hala2|7alak|halak|7ala2an)\b/gi,
    meaning: "earrings (حلق)",
    searchTerms: ["earring", "earrings"],
    kind: "product",
  },
  {
    regex: /\b(selsela|selselah|3o2d|3okd|ekd)\b/gi,
    meaning: "necklace (سلسلة / عقد)",
    searchTerms: ["necklace"],
    kind: "product",
  },
  {
    regex: /\b(sama3a|sama3at|samaa3a|earbods|airbods)\b/gi,
    meaning: "earbuds / headphones (سماعة)",
    searchTerms: ["earbuds", "wireless", "headphones"],
    kind: "product",
  },
  {
    regex: /\b(gerab|jrab|jerab|kavar|cover\s+mobile)\b/gi,
    meaning: "phone case (جراب موبايل)",
    searchTerms: ["phone case", "case"],
    kind: "product",
  },
  {
    regex: /\b(abajora|abajoora|lamba|lampah)\b/gi,
    meaning: "lamp (أباجورة / لمبة)",
    searchTerms: ["lamp", "stand lamp"],
    kind: "product",
  },
  {
    regex: /\b(korasa|korasah|daftar|notbok)\b/gi,
    meaning: "notebook (كراسة / نوت بوك)",
    searchTerms: ["notebook"],
    kind: "product",
  },
  {
    regex: /\b(2alam|alam|a2lam|penn)\b/gi,
    meaning: "pen (قلم)",
    searchTerms: ["pen"],
    kind: "product",
  },
  {
    regex: /\b(borger|borgar|sandawitch|sandawitsh)\b/gi,
    meaning: "burger (برجر)",
    searchTerms: ["burger", "beef burger"],
    kind: "product",
  },

  // ─── Colors (including Egyptian masculine & feminine forms) ───
  {
    regex: /\b(azra2|azrak|azraq|zar2a|zar2ah|zarka|zarkah|zarqa|zarqah|el\s*zar2a|el\s*zar2ah|el\s*azra2)\b/gi,
    meaning: "blue color (أزرق / زرقاء — this is the COLOR BLUE, NOT jackets or another product!)",
    searchTerms: ["blue"],
    kind: "color",
  },
  {
    regex: /\b(a7mar|ahmar|7amra|7amrah|hamra|hamrah|el\s*7amra|el\s*a7mar)\b/gi,
    meaning: "red color (أحمر / حمراء)",
    searchTerms: ["red"],
    kind: "color",
  },
  {
    regex: /\b(eswed|aswad|iswed|eswid|soda|sodah|sawda|sawdah|el\s*soda|el\s*eswed)\b/gi,
    meaning: "black color (أسود / سوداء)",
    searchTerms: ["black"],
    kind: "color",
  },
  {
    regex: /\b(abyad|abiad|abya2|beda|bedah|bayda|baydah|beeda|el\s*beda)\b/gi,
    meaning: "white color (أبيض / بيضاء)",
    searchTerms: ["white"],
    kind: "color",
  },
  {
    regex: /\b(a5dar|akhdar|5adra|5adrah|khadra|khadrah)\b/gi,
    meaning: "green color (أخضر / خضراء)",
    searchTerms: ["green"],
    kind: "color",
  },
  {
    regex: /\b(asfar|safra|safrah)\b/gi,
    meaning: "yellow color (أصفر / صفراء)",
    searchTerms: ["yellow"],
    kind: "color",
  },
  {
    regex: /\b(bony|bonni|bonny|bunni)\b/gi,
    meaning: "brown color (بني)",
    searchTerms: ["brown", "leather"],
    kind: "color",
  },
  {
    regex: /\b(romady|ramady|romadi|ramadi)\b/gi,
    meaning: "grey color (رمادي)",
    searchTerms: ["grey", "gray"],
    kind: "color",
  },
  {
    regex: /\b(dahaby|dahabi|zahaby|zahabi)\b/gi,
    meaning: "gold color (ذهبي)",
    searchTerms: ["gold"],
    kind: "color",
  },
  {
    regex: /\b(faddy|fadi|faddi|feddy|feddi)\b/gi,
    meaning: "silver color (فضي)",
    searchTerms: ["silver"],
    kind: "color",
  },
  {
    regex: /\b(bamba|bambi|wardy|wardi)\b/gi,
    meaning: "pink color (بينك / وردي)",
    searchTerms: ["pink"],
    kind: "color",
  },

  // ─── Commerce, Variants & Intent Terms ───
  {
    regex: /\b(ma2as|ma2asat|ma2asy|makas|makasat|m2as|m2asat)\b/gi,
    meaning: "size / sizes (مقاس / مقاسات)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(lon|alwan|elwan|alwaan)\b/gi,
    meaning: "color / colors (لون / ألوان)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(ashteri|eshteri|ashtry|eshtry|ashteeri)\b/gi,
    meaning: "to buy / purchase (أشتري)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(3ayez|3ayz|3ayza|3ayzah|3awz|3awza|3awez|3aweza)\b/gi,
    meaning: "I want (عايز / عايزة)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(wa7ed|wa7da|wa7dah|wahed|wahda|wahdah)\b/gi,
    meaning: "one item / 1 piece (واحد / واحدة)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(mafish|mafesh|mfeesh|mfesh|mafeesh)\b/gi,
    meaning: "isn't there / do you not have (مفيش)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(se3r|el\s*se3r|as3ar|bekam|bkam|be\s+kam|b\s+kam)\b/gi,
    meaning: "price / how much (السعر / بكام)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(tawseel|tawsil|sha7n|shahn|el\s*sha7n)\b/gi,
    meaning: "shipping / delivery (شحن / توصيل)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(3andoko|3andkom|3andak|3andeko|3andokom)\b/gi,
    meaning: "do you have / at your store (عندكم)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(fih\s+menha|feh\s+menha|fi\s+menha|fih\s+menno|feh\s+menno|fih\s+meno)\b/gi,
    meaning: "do you have options/variants of it (فيه منها / فيه منه)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(mesh\s+enta|msh\s+enta|lessa\s+2ayel|lesa\s+2ayel|lessa\s+ayel)\b/gi,
    meaning: "didn't you just say (مش أنت لسه قايل — customer is referring directly to what you offered in the previous message!)",
    searchTerms: [],
    kind: "commerce",
  },
  {
    regex: /\b(batkalem|batkallem|batkalm)\b/gi,
    meaning: "I am talking about (بتكلم عن)",
    searchTerms: [],
    kind: "commerce",
  },
];

/**
 * Decode Egyptian Franco-Arabic terms in a customer message into structured hints
 * and catalog search terms.
 */
export function decodeFrancoMessage(text = "") {
  const input = String(text || "");
  if (!input.trim()) {
    return { hasFrancoHints: false, hints: [], searchTerms: [], promptNote: "" };
  }

  const hints = [];
  const searchTerms = new Set();
  const seenMeanings = new Set();

  for (const entry of FRANCO_GLOSSARY) {
    entry.regex.lastIndex = 0;
    const match = input.match(entry.regex);
    if (match && match.length > 0 && !seenMeanings.has(entry.meaning)) {
      seenMeanings.add(entry.meaning);
      hints.push({
        token: match[0].trim(),
        meaning: entry.meaning,
        kind: entry.kind,
      });
      for (const term of entry.searchTerms) {
        searchTerms.add(term);
      }
    }
  }

  if (hints.length === 0) {
    return { hasFrancoHints: false, hints: [], searchTerms: [], promptNote: "" };
  }

  const lines = [
    `\n\n═══ INTERNAL EGYPTIAN FRANCO-ARABIC DECODER (PRIVATE — NEVER ECHO THIS BLOCK) ═══`,
    `The customer's message contains Egyptian Franco-Arabic terms. Use these EXACT meanings:`,
    ...hints.map((h) => `• "${h.token}" = ${h.meaning}`),
    `CRITICAL: Follow the conversation history! When the customer mentions a color (e.g., zar2a/blue, 7amra/red, soda/black) after discussing a product (e.g., Shoes), they mean THAT COLOR VARIANT of the discussed product — NEVER invent a different product category.`,
  ];

  return {
    hasFrancoHints: true,
    hints,
    searchTerms: Array.from(searchTerms),
    promptNote: lines.join("\n"),
  };
}

/**
 * Expand a product search query that may contain Egyptian Franco-Arabic words
 * (e.g. "gazma zar2a") into catalog-friendly English search terms ("shoes", "blue").
 */
export function expandSearchQueryWithFranco(query = "") {
  const raw = String(query || "").trim();
  if (!raw) return [];
  const decoded = decodeFrancoMessage(raw);
  const rawTerms = raw
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  return Array.from(new Set([...decoded.searchTerms, ...rawTerms]));
}
