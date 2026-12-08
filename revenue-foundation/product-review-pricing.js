import { timestamp } from "../market-scanner/model.js";

const HOUR = 3_600_000;
const MAX_API_PRICE_AGE = 24 * HOUR;
const TIME_WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const MERCHANT_ITEM = /^https:\/\/item\.rakuten\.co\.jp\/[\w-]+\/[\w.-]+\/?$/u;
const PRICE_CLAIM = /(?:¥|JPY)\s*\d|(?:\d[\d,.]*|[〇零一二三四五六七八九十百千万億]+)\s*(?:万|千|百)?\s*(?:円|JPY)|\d+(?:\.\d+)?\s*%\s*(?:OFF|オフ|引き)|期間限定価格|タイムセール|早割(?:中|価格)|今だけ|送料無料|実質無料/iu;
const UNKNOWN_PRICE = Object.freeze({ itemPrice: null, observedAt: null, status: "UNKNOWN" });

function parsedTimestamp(value) {
  if (typeof value !== "string" || !TIME_WITH_OFFSET.test(value)) return NaN;
  try {
    return Date.parse(timestamp(value, "price timestamp"));
  } catch {
    return NaN;
  }
}

function merchantKey(value) {
  if (typeof value !== "string" || value.trim() !== value || !MERCHANT_ITEM.test(value)) return null;
  const parsed = URL.parse(value);
  return parsed?.pathname.split("/").filter(Boolean).length === 2
    ? parsed.pathname.replace(/\/$/, "")
    : null;
}

/**
 * Validate a price observation for a private preview. Undefined collection means
 * offline mode; an attempted but unsuccessful collection supersedes manual prices.
 */
export function resolveProductReviewPrice({ asOf, manual = null, collection, itemCode, merchantUrl }) {
  const now = parsedTimestamp(asOf);
  const api = collection !== undefined;
  const observation = api ? collection : manual;
  const expectedMerchant = merchantKey(merchantUrl);
  if (!Number.isFinite(now) || !expectedMerchant || typeof itemCode !== "string" ||
      !/^[\w-]+:[\w.-]+$/u.test(itemCode) ||
      !expectedMerchant.startsWith(`/${itemCode.split(":")[0]}/`) || !observation ||
      observation.isSynthetic === true) return UNKNOWN_PRICE;

  const observed = parsedTimestamp(observation.observedAt);
  const validUntil = api ? observed + MAX_API_PRICE_AGE : parsedTimestamp(observation.validUntil);
  if (!(observed <= now && now < validUntil)) return UNKNOWN_PRICE;
  if (api && (observation.status !== "CONFIRMED" || observation.itemCode !== itemCode ||
      observation.availability !== "AVAILABLE" || merchantKey(observation.itemUrl) !== expectedMerchant)) return UNKNOWN_PRICE;
  if (api) {
    const { status, startsAt, endsAt } = observation.saleWindow ?? {};
    if (!["OBSERVED", "NOT_SPECIFIED"].includes(status) ||
        (startsAt !== null && !(parsedTimestamp(startsAt) <= now)) ||
        (endsAt !== null && !(now < parsedTimestamp(endsAt)))) return UNKNOWN_PRICE;
  }
  if (!api && ((observation.itemCode != null && observation.itemCode !== itemCode) ||
      (observation.merchantUrl != null && merchantKey(observation.merchantUrl) !== expectedMerchant))) return UNKNOWN_PRICE;

  const { yen, tax } = observation.itemPrice ?? {};
  if (!Number.isSafeInteger(yen) || yen < 0 || !["INCLUDED", "EXCLUDED"].includes(tax)) return UNKNOWN_PRICE;
  // Match the existing template's second-level datetime grammar.
  const observedAt = new Date(observed).toISOString().replace(/\.\d{3}Z$/, "Z");
  return { itemPrice: { yen, tax }, observedAt, status: api ? "API" : "MANUAL" };
}

export function hasFixedPriceClaim(copy) {
  return typeof copy === "string" && PRICE_CLAIM.test(copy.normalize("NFKC").replace(/\p{Cf}/gu, ""));
}
