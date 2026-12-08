import { setTimeout as wait } from "node:timers/promises";
import { SITE_URL } from "../lib/site-config.js";
import { fetchWithRetry, MIN_RETRY_INTERVAL_MS } from "../keyword-research/http.js";
import { timestamp } from "../market-scanner/model.js";
import { isProductAffiliateLink } from "./product-publication-seo.js";

const ITEM_API = "https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260701";
const RANKING_API = "https://openapi.rakuten.co.jp/ichibaranking/api/IchibaItem/Ranking/20220601";
const MEDIA_TERMS_URL = "https://affiliate.rakuten.co.jp/guides/rule/";
const IMAGE_HOSTS = new Set(["image.rakuten.co.jp", "thumbnail.image.rakuten.co.jp"]);
const REQUEST_ORIGIN = new URL(SITE_URL).origin;
const ITEM_CODE = /^[a-z0-9_-]{1,80}:[a-z0-9_.-]{1,100}$/i;
const ITEM_PARAMS = { hits: 1, availability: 0 };
const RANGE_FIELDS = [1, 2, 3];
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?$/;
const OFFSET_TIME = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const RFC_DATE = /^(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat), (\d{2}) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{4}) ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d) (GMT|[+-](?:[01]\d|2[0-3])[0-5]\d)$/;
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
let nextRequest = Promise.resolve();

function rakutenRequest(url, options) {
  const request = nextRequest.then(() => fetchWithRetry(url, options));
  nextRequest = request.catch(() => undefined).then(() => wait(MIN_RETRY_INTERVAL_MS));
  return request;
}

function configuredCredentials() {
  return {
    applicationId: process.env.RAKUTEN_APP_ID,
    accessKey: process.env.RAKUTEN_SECRET,
    affiliateId: process.env.RAKUTEN_AFFILIATE_ID,
  };
}

export function containsConfiguredRakutenCredential(text) {
  const secrets = Object.values(configuredCredentials()).filter((secret) => secret?.trim());
  return containsCredential(text, secrets);
}

function containsCredential(value, secrets) {
  for (let text = value;;) {
    if (secrets.some((secret) => text.includes(secret) || text.includes(encodeURIComponent(secret)))) return true;
    // URL fields can contain another encoded URL. Only decode for the check.
    let decoded;
    try {
      decoded = decodeURIComponent(text);
    } catch {
      decoded = text.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16)));
    }
    if (decoded === text) return false;
    text = decoded;
  }
}

function safeText(value, secrets, maxLength = 1024) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  return containsCredential(value, secrets) ? null : value;
}

function httpsUrl(value, secrets) {
  const source = safeText(value, secrets, 4096);
  const url = source && URL.parse(source);
  return url?.protocol === "https:" && !url.username && !url.password && !url.port && !url.hash ? url : null;
}

function itemPath(value, secrets) {
  const url = httpsUrl(value, secrets);
  if (url?.hostname !== "item.rakuten.co.jp" || url.search || !/^\/[a-z0-9_-]+\/[a-z0-9_.-]+\/?$/i.test(url.pathname)) return null;
  return url.pathname.replace(/\/$/, "");
}

function matchingAffiliateItemUrl(value, merchantPath, secrets) {
  if (itemPath(value, secrets) === merchantPath) return true;
  const url = httpsUrl(value, secrets);
  if (url?.hostname !== "hb.afl.rakuten.co.jp" || !/^\/(?:hgc|ichiba)\/[^/]+\/?$/.test(url.pathname)) return false;
  const pc = url.searchParams.getAll("pc");
  // This API field can be a tracking URL. Use its declared PC destination
  // only as a cross-check, and never use it as a purchase link.
  return pc.length === 1 && itemPath(pc[0], secrets) === merchantPath;
}

function gtin(value) {
  if (!/^(?:\d{8}|\d{13})$/.test(value ?? "")) return null;
  const reversed = [...value].reverse();
  const checksum = reversed.reduce((sum, digit, index) => sum + Number(digit) * (index % 2 ? 3 : 1), 0);
  return checksum % 10 === 0 ? value : null;
}

function imageOptions(row, secrets) {
  const sets = [row.mediumImageUrls, row.smallImageUrls];
  const images = sets.flatMap((set) => Array.isArray(set) ? set : []);
  const urls = new Set(images.flatMap((entry) => {
    const url = httpsUrl(entry?.imageUrl, secrets);
    return url && IMAGE_HOSTS.has(url.hostname) ? [url.href] : [];
  }));
  return Array.from(urls, (url) => ({ url, permission: "UNKNOWN", termsUrl: MEDIA_TERMS_URL }));
}

function apiTimestamp(value, secrets, allowRfc = false) {
  const text = safeText(value, secrets, 64);
  if (!text) return null;
  const rfc = allowRfc && text.match(RFC_DATE);
  let iso = text;
  if (rfc) {
    const month = String(MONTHS.indexOf(rfc[2]) + 1).padStart(2, "0");
    const zone = rfc[5] === "GMT" ? "Z" : rfc[5].slice(0, 3) + ":" + rfc[5].slice(3);
    iso = rfc[3] + "-" + month + "-" + rfc[1] + "T" + rfc[4] + zone;
  }
  if (!OFFSET_TIME.test(iso)) return null;
  try {
    return timestamp(iso, "Rakuten timestamp");
  } catch {
    return null;
  }
}

function localSaleTime(value, secrets) {
  const parts = safeText(value, secrets, 24)?.match(LOCAL_TIME);
  if (!parts) return null;
  const local = parts[1] + "T" + parts[2] + ":" + parts[3] + ":" + (parts[4] ?? "00");
  // Validate the civil date without using this temporary offset as a sales time.
  return apiTimestamp(local + "Z", []) ? local : null;
}

function normalizeSaleWindow(row, secrets) {
  const hasStart = row.startTime != null && row.startTime !== "";
  const hasEnd = row.endTime != null && row.endTime !== "";
  const startsAt = apiTimestamp(row.startTime, secrets);
  const endsAt = apiTimestamp(row.endTime, secrets);
  const startsAtLocal = startsAt ? null : localSaleTime(row.startTime, secrets);
  const endsAtLocal = endsAt ? null : localSaleTime(row.endTime, secrets);
  if ((hasStart && !startsAt && !startsAtLocal) || (hasEnd && !endsAt && !endsAtLocal) ||
      (startsAt && endsAt && startsAt >= endsAt) || (startsAtLocal && endsAtLocal && startsAtLocal >= endsAtLocal)) {
    return { status: "UNKNOWN", startsAt: null, endsAt: null };
  }
  if (startsAtLocal || endsAtLocal) return { status: "TIMEZONE_UNKNOWN", startsAt, endsAt, startsAtLocal, endsAtLocal };
  return { status: hasStart || hasEnd ? "OBSERVED" : "NOT_SPECIFIED", startsAt, endsAt };
}

function yen(value, secrets) {
  // The marketplace can return JSON numbers or decimal integer strings.
  if (typeof value === "string" && !/^\d{1,15}$/.test(value)) return null;
  const amount = typeof value === "string" ? Number(value) : value;
  return Number.isSafeInteger(amount) && amount > 0 && !containsCredential(String(value), secrets) &&
    !containsCredential(String(amount), secrets) ? amount : null;
}

function normalizePrices(row, secrets) {
  const priceRanges = {};
  let incompleteRange = false;
  for (const index of RANGE_FIELDS) {
    const min = row["itemPriceMin" + index];
    const max = row["itemPriceMax" + index];
    if (min == null && max == null) continue;
    const minYen = yen(min, secrets);
    const maxYen = yen(max, secrets);
    if (minYen === null || maxYen === null || minYen > maxYen) incompleteRange = true;
    else priceRanges["item_price_min" + index] = { minYen, maxYen };
  }
  const tax = row.taxFlag === 0 ? "INCLUDED" : row.taxFlag === 1 ? "EXCLUDED" : null;
  const amount = yen(row.itemPrice, secrets);
  const listedPrice = amount !== null && tax ? { yen: amount, tax } : null;
  const priceBaseField = /^item_price_min[123]$/.test(safeText(row.itemPriceBaseField, secrets, 32) ?? "") ? row.itemPriceBaseField : null;
  const ranges = Object.values(priceRanges);
  const differentAmounts = ranges.some(({ minYen, maxYen }) => minYen !== maxYen || minYen !== amount);
  const knownRange = row.hasPriceRange === 1 || ranges.some(({ minYen, maxYen }) => minYen !== maxYen);
  const ambiguous = incompleteRange || differentAmounts ||
    (row.hasPriceRange != null && row.hasPriceRange !== 0 && row.hasPriceRange !== 1) ||
    (Boolean(row.itemPriceBaseField) && (!priceBaseField || priceRanges[priceBaseField]?.minYen !== amount));
  const priceKind = knownRange ? "VARIANT_RANGE" : listedPrice && !ambiguous ? "LISTED_AMOUNT" : "UNKNOWN";
  return { priceKind, listedPrice, priceBaseField, priceRanges };
}

function normalizeProduct(row, merchantPath, secrets, observedAt) {
  const availability = row.availability === 1 ? "AVAILABLE" : row.availability === 0 ? "UNAVAILABLE" : "UNKNOWN";
  const saleWindow = normalizeSaleWindow(row, secrets);
  const prices = normalizePrices(row, secrets);
  const open = ["OBSERVED", "NOT_SPECIFIED"].includes(saleWindow.status) &&
    (!saleWindow.startsAt || observedAt >= saleWindow.startsAt) && (!saleWindow.endsAt || observedAt < saleWindow.endsAt);
  return {
    itemName: safeText(row.itemName, secrets),
    itemUrl: "https://item.rakuten.co.jp" + merchantPath + "/",
    // Only explicit identifier fields are used; identifiers are never inferred from names or URLs.
    janCode: gtin(safeText(row.janCode, secrets, 13)),
    modelNumber: safeText(row.modelNumber, secrets, 80),
    ...prices,
    itemPrice: availability === "AVAILABLE" && open && prices.priceKind === "LISTED_AMOUNT" ? prices.listedPrice : null,
    saleWindow,
    availability,
    shippingIncluded: row.postageFlag === 0 ? true : row.postageFlag === 1 ? false : null,
    images: imageOptions(row, secrets),
    affiliateRate: Number.isFinite(row.affiliateRate) && row.affiliateRate >= 0 && row.affiliateRate <= 100 ? row.affiliateRate : null,
  };
}

function unknownRanking(genreId, reasonCode, dates = {}) {
  return { status: "UNKNOWN", genreId, rank: null, observedAt: null, sourceUpdatedAt: null, reasonCode, ...dates };
}

function unknownProduct(itemCode, genreId, reasonCode) {
  return {
    status: "UNKNOWN", reasonCode, observedAt: null, itemCode,
    itemName: null, itemUrl: null, janCode: null, modelNumber: null, itemPrice: null, listedPrice: null,
    priceKind: "UNKNOWN", priceBaseField: null, priceRanges: {},
    saleWindow: { status: "UNKNOWN", startsAt: null, endsAt: null },
    availability: "UNKNOWN", shippingIncluded: null, images: [], affiliateUrl: null, affiliateRate: null,
    affiliateReasonCode: reasonCode, appliedAffiliateRate: null, checkout: null,
    ranking: unknownRanking(genreId, genreId === null ? "NOT_REQUESTED" : reasonCode),
  };
}

async function lookup(api, params, credentials, request) {
  const { applicationId, accessKey } = credentials;
  const url = new URL(api);
  const query = { applicationId, ...params, format: "json", formatVersion: 1 };
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  try {
    const response = await request(url, {
      headers: { accessKey, Origin: REQUEST_ORIGIN },
      referrer: SITE_URL + "/",
      referrerPolicy: "no-referrer-when-downgrade",
      redirect: "error",
    });
    if (response.status === 401 || response.status === 403) return { reason: "AUTH_REJECTED" };
    if (!response.ok) return { reason: "HTTP_ERROR" };
    let data;
    try {
      data = await response.json();
    } catch {
      return { reason: "INVALID_RESPONSE" };
    }
    if (data?.error || data?.errors) return { reason: "API_ERROR" };
    if (!Array.isArray(data?.Items) || data.Items.some((value) => typeof value?.Item?.itemCode !== "string")) {
      return { reason: "INVALID_RESPONSE" };
    }
    return { rows: data.Items.map(({ Item }) => Item), lastBuildDate: data.lastBuildDate };
  } catch {
    return { reason: "REQUEST_FAILED" };
  }
}

function exactItem(result, itemCode) {
  if (!result.rows) return { reason: result.reason };
  if (!result.rows.length) return { reason: "ITEM_NOT_FOUND" };
  const [row] = result.rows;
  const shop = itemCode.split(":")[0];
  if (result.rows.length !== 1 || row.itemCode !== itemCode || (row.shopCode != null && row.shopCode !== shop)) {
    return { reason: "ITEM_MISMATCH" };
  }
  return { row };
}

/** Collect a listed product observation. Checkout terms and effective partner rate require separate proof. */
export async function collectRakutenProduct({ itemCode, merchantUrl, rankingGenreId, credentials = configuredCredentials(),
  request = rakutenRequest, now = () => new Date() }) {
  if (typeof itemCode !== "string" || !ITEM_CODE.test(itemCode)) throw new Error("INVALID_RAKUTEN_ITEM_CODE");
  const genreId = rankingGenreId == null ? null : String(rankingGenreId);
  if (genreId !== null && !/^\d{1,12}$/.test(genreId)) throw new Error("INVALID_RAKUTEN_GENRE_ID");
  const { applicationId, accessKey, affiliateId } = credentials ?? {};
  if (![applicationId, accessKey].every((value) => typeof value === "string" && value.trim())) {
    return unknownProduct(itemCode, genreId, "AUTH_MISSING");
  }
  const auth = { applicationId, accessKey };
  const tracking = typeof affiliateId === "string" && affiliateId.trim() ? affiliateId : null;
  const secrets = [applicationId, accessKey, tracking].filter(Boolean);
  if (safeText(itemCode, secrets) === null || (genreId !== null && safeText(genreId, secrets) === null)) {
    throw new Error("INVALID_RAKUTEN_LOOKUP_INPUT");
  }
  const expectedPath = merchantUrl == null ? null : itemPath(merchantUrl, secrets);
  if (merchantUrl != null && !expectedPath) throw new Error("INVALID_RAKUTEN_LOOKUP_INPUT");

  const params = { ...ITEM_PARAMS, itemCode };
  const normal = exactItem(await lookup(ITEM_API, params, auth, request), itemCode);
  if (!normal.row) return unknownProduct(itemCode, genreId, normal.reason);
  const merchantPath = itemPath(normal.row.itemUrl, secrets);
  if (merchantPath?.split("/")[1] !== itemCode.split(":")[0] || (expectedPath && merchantPath !== expectedPath)) {
    return unknownProduct(itemCode, genreId, "MERCHANT_URL_MISMATCH");
  }
  const observedAt = new Date(now()).toISOString();
  const result = {
    ...unknownProduct(itemCode, genreId, "NOT_REQUESTED"),
    ...normalizeProduct(normal.row, merchantPath, secrets, observedAt),
    status: "CONFIRMED", reasonCode: null, observedAt,
  };

  if (tracking) {
    const { row, reason } = exactItem(await lookup(ITEM_API, { ...params, affiliateId: tracking }, auth, request), itemCode);
    const candidate = row && safeText(row.affiliateUrl, secrets, 4096);
    if (!row) result.affiliateReasonCode = reason;
    else if (!matchingAffiliateItemUrl(row.itemUrl, merchantPath, secrets) ||
      !candidate || !isProductAffiliateLink(candidate, result.itemUrl)) result.affiliateReasonCode = "AFFILIATE_DESTINATION_UNVERIFIED";
    else {
      result.affiliateUrl = candidate;
      result.affiliateReasonCode = null;
    }
  }

  if (genreId !== null) {
    const ranking = await lookup(RANKING_API, { genreId, period: "realtime" }, auth, request);
    const obtainedAt = ranking.rows ? new Date(now()).toISOString() : null;
    const updatedAt = apiTimestamp(ranking.lastBuildDate, secrets, true);
    const dates = { observedAt: obtainedAt, sourceUpdatedAt: updatedAt && obtainedAt && updatedAt <= obtainedAt ? updatedAt : null };
    const matching = ranking.rows?.filter((row) => row.itemCode === itemCode) ?? [];
    const rank = matching.length === 1 && Number.isSafeInteger(matching[0].rank) && matching[0].rank > 0 ? matching[0].rank : null;
    result.ranking = rank === null
      ? unknownRanking(genreId, ranking.reason ?? "RANK_NOT_OBSERVED", dates)
      : { status: "CONFIRMED", genreId, rank, ...dates, reasonCode: null };
  }
  return result;
}
