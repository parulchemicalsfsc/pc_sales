/**
 * Category-aware product rate lookup across custom_rates JSON, legacy regional/tier
 * columns, and standard_rate fallback.
 *
 * Resolution order:
 * 1. custom_rates[requestedRegion][category] (or synonym)
 * 2. custom_rates["Gujarat"][category] (if requested region lacks that category)
 * 3. Legacy columns rate_{region}_{category} / rate_gujarat_{category}
 * 4. Region base rate (rate_{region})
 * 5. standard_rate / rate_gujarat
 */

const CATEGORY_SYNONYMS: Record<string, string[]> = {
  sabhasad: ["customer", "farmer", "retailer", "individual"],
  customer: ["sabhasad", "farmer", "retailer"],
  mantri: ["distributor", "wholesaler"],
  distributor: ["mantri", "wholesaler"],
  doctor: ["dr", "physician"],
  shopkeeper: ["retailer", "dealer"],
  "field officer": ["field_officer", "fo", "staff"],
  field_officer: ["field officer", "fo", "staff"],
};

export function parseCustomRates(raw: any): Record<string, Record<string, number>> {
  if (!raw) return {};
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return typeof raw === "object" ? raw : {};
}

function findRegionRates(
  customRates: Record<string, Record<string, any>>,
  regionName: string
): Record<string, any> | undefined {
  const target = regionName.trim().toLowerCase();
  for (const rKey of Object.keys(customRates)) {
    if (rKey.trim().toLowerCase() === target) {
      return customRates[rKey];
    }
  }
  return undefined;
}

function findCategoryRate(
  regionRates: Record<string, any> | undefined,
  categoryName: string
): number | null {
  if (!regionRates || typeof regionRates !== "object") return null;
  const target = categoryName.trim().toLowerCase();

  // Exact case-insensitive match first
  for (const cKey of Object.keys(regionRates)) {
    if (cKey.trim().toLowerCase() === target) {
      const val = Number(regionRates[cKey]);
      if (!isNaN(val) && val > 0) return val;
    }
  }

  // Synonym fallback
  const synonyms = CATEGORY_SYNONYMS[target] || [];
  for (const syn of synonyms) {
    for (const cKey of Object.keys(regionRates)) {
      if (cKey.trim().toLowerCase() === syn) {
        const val = Number(regionRates[cKey]);
        if (!isNaN(val) && val > 0) return val;
      }
    }
  }

  return null;
}

export function getProductRate(
  product: any,
  region?: string,
  category?: string
): number {
  if (!product) return 0;

  const targetRegion = (region || "Gujarat").trim();
  const targetCategory = (category || "Sabhasad").trim();
  const customRates = parseCustomRates(product.custom_rates);

  // 1. Requested region -> category
  const reqRegionRates = findRegionRates(customRates, targetRegion);
  const directRate = findCategoryRate(reqRegionRates, targetCategory);
  if (directRate !== null) return directRate;

  // 2. Gujarat default -> category (when another state only has partial overrides)
  if (targetRegion.toLowerCase() !== "gujarat") {
    const gujRates = findRegionRates(customRates, "Gujarat");
    const gujCatRate = findCategoryRate(gujRates, targetCategory);
    if (gujCatRate !== null) return gujCatRate;
  }

  // 3. Legacy region + category columns (e.g. rate_gujarat_mantri / rate_gujarat_sabhasad)
  const regLower = targetRegion.toLowerCase();
  const rKey = regLower === "madhya pradesh" ? "mp" : regLower;
  const catSlug = targetCategory.toLowerCase().replace(/\s+/g, "_");
  for (const col of [`rate_${rKey}_${catSlug}`, `rate_gujarat_${catSlug}`]) {
    const val = Number(product[col]);
    if (!isNaN(val) && val > 0) return val;
  }

  // 4. Region specific base column (rate_gujarat, rate_maharashtra, rate_mp)
  const regBase = Number(product[`rate_${rKey}`]);
  if (!isNaN(regBase) && regBase > 0) return regBase;

  // 5. Standard rate fallback
  const std = Number(product.standard_rate);
  if (!isNaN(std) && std > 0) return std;

  // 6. Legacy Gujarat base rate
  const gujBase = Number(product.rate_gujarat);
  if (!isNaN(gujBase) && gujBase > 0) return gujBase;

  return 0;
}
