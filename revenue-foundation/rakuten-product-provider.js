import { setTimeout as wait } from "node:timers/promises";
import { SITE_URL } from "../lib/site-config.js";
import { fetchWithRetry, MIN_RETRY_INTERVAL_MS } from "../keyword-research/http.js";

const ITEM_API = "https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260701";
const RANKING_API = "https://openapi.rakuten.co.jp/ichibaranking/api/IchibaItem/Ranking/20220601";
const MEDIA_TERMS_URL = "https://affiliate.rakuten.co.jp/guides/rule/";
const IMAGE_HOSTS = new Set(["image.rakuten.co.jp", "thumbnail.image.rakuten.co.jp"]);
const AFFILIATE_HOSTS = new Set(["hb.afl.rakuten.co.jp", "afl.rakuten.co.jp"]);
const REQUEST_ORIGIN = new URL(SITE_URL).origin;
const ITEM_CODE = /^[a-z0-9_-]{1,80}:[a-z0-9_-]{1,100}$/i;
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

function safeText(value, secrets, maxLength = 1024) {
  if (typeof value !== "string" || !value.trim() || value.length > maxLength || /[\u0000-\u001f\u007f]/u.test(value)) return null;
  if (secrets.some((secret) => value.includes(secret) || value.includes(encodeURIComponent(secret)))) return null;
  return value;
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

function affiliateLink(source, merchantPath, secrets) {
  const url = httpsUrl(source, secrets);
  if (!merchantPath || !url || !AFFILIATE_HOSTS.has(url.hostname) || !/^\/(?:hgc|ichiba)\/[^/]+\/?$/.test(url.pathname)) return null;
  const destinations = url.searchParams.getAll("pc");
  return destinations.length === 1 && itemPath(destinations[0], secrets) === merchantPath ? source : null;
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

function normalizeProduct(row, itemCode, credentials, secrets) {
  const merchantPath = itemPath(row.itemUrl, secrets);
  const sameShop = merchantPath?.split("/")[1] === itemCode.split(":")[0];
  const tax = new Map([[0, "INCLUDED"], [1, "EXCLUDED"]]).get(row.taxFlag);
  return {
    itemName: safeText(row.itemName, secrets),
    itemUrl: sameShop ? `https://item.rakuten.co.jp${merchantPath}/` : null,
    // Only explicit identifier fields are used; identifiers are never inferred from names or URLs.
    janCode: gtin(safeText(row.janCode, secrets, 13)),
    modelNumber: safeText(row.modelNumber, secrets, 80),
    itemPrice: Number.isSafeInteger(row.itemPrice) && row.itemPrice > 0 && tax ? { yen: row.itemPrice, tax } : null,
    availability: row.availability === 1 ? "AVAILABLE" : row.availability === 0 ? "UNAVAILABLE" : "UNKNOWN",
    shippingIncluded: row.postageFlag === 0 ? true : row.postageFlag === 1 ? false : null,
    images: sameShop ? imageOptions(row, secrets) : [],
    affiliateUrl: credentials.affiliateId && sameShop ? affiliateLink(row.affiliateUrl, merchantPath, secrets) : null,
    affiliateRate: Number.isFinite(row.affiliateRate) && row.affiliateRate >= 0 && row.affiliateRate <= 100 ? row.affiliateRate : null,
  };
}

function unknownRanking(genreId, reasonCode) {
  return { status: "UNKNOWN", genreId, rank: null, observedAt: null, reasonCode };
}

function unknownProduct(itemCode, genreId, reasonCode) {
  return {
    status: "UNKNOWN", reasonCode, observedAt: null, itemCode,
    itemName: null, itemUrl: null, janCode: null, modelNumber: null, itemPrice: null,
    availability: "UNKNOWN", shippingIncluded: null, images: [], affiliateUrl: null, affiliateRate: null,
    appliedAffiliateRate: null, checkout: null,
    ranking: unknownRanking(genreId, genreId === null ? "NOT_REQUESTED" : reasonCode),
  };
}

async function lookup(api, params, credentials, request) {
  const { applicationId, accessKey, affiliateId } = credentials;
  const url = new URL(api);
  const query = { applicationId, accessKey, ...params, format: "json" };
  if (affiliateId) query.affiliateId = affiliateId;
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  try {
    const response = await request(url, {
      headers: { accessKey, Authorization: `Bearer ${accessKey}`, Origin: REQUEST_ORIGIN },
      referrer: `${SITE_URL}/`,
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
    return { rows: data.Items.map(({ Item }) => Item) };
  } catch {
    return { reason: "REQUEST_FAILED" };
  }
}

/** Collect a listed product observation. Checkout terms and effective partner rate require separate proof. */
export async function collectRakutenProduct({ itemCode, rankingGenreId, credentials = configuredCredentials(),
  request = rakutenRequest, now = () => new Date() }) {
  if (typeof itemCode !== "string" || !ITEM_CODE.test(itemCode)) throw new Error("INVALID_RAKUTEN_ITEM_CODE");
  const genreId = rankingGenreId == null ? null : String(rankingGenreId);
  if (genreId !== null && !/^\d{1,12}$/.test(genreId)) throw new Error("INVALID_RAKUTEN_GENRE_ID");
  const { applicationId, accessKey, affiliateId } = credentials ?? {};
  if (![applicationId, accessKey].every((value) => typeof value === "string" && value.trim())) {
    return unknownProduct(itemCode, genreId, "AUTH_MISSING");
  }
  const auth = { applicationId, accessKey, affiliateId: typeof affiliateId === "string" && affiliateId.trim() ? affiliateId : null };
  const secrets = [applicationId, accessKey];
  if (safeText(itemCode, secrets) === null || (genreId !== null && safeText(genreId, secrets) === null)) {
    throw new Error("INVALID_RAKUTEN_LOOKUP_INPUT");
  }
  const itemResult = await lookup(ITEM_API, { itemCode, hits: 1 }, auth, request);
  if (!itemResult.rows) return unknownProduct(itemCode, genreId, itemResult.reason);
  const items = itemResult.rows.filter((row) => row.itemCode === itemCode);
  if (items.length !== 1 || itemResult.rows.length !== 1) {
    return unknownProduct(itemCode, genreId, itemResult.rows.length ? "ITEM_MISMATCH" : "ITEM_NOT_FOUND");
  }
  const observedAt = new Date(now()).toISOString();
  const result = {
    ...unknownProduct(itemCode, genreId, "NOT_REQUESTED"),
    ...normalizeProduct(items[0], itemCode, auth, secrets),
    status: "CONFIRMED", reasonCode: null, observedAt,
  };
  if (genreId !== null) {
    const ranking = await lookup(RANKING_API, { genreId, period: "realtime" }, auth, request);
    const matching = ranking.rows?.filter((row) => row.itemCode === itemCode) ?? [];
    const rank = matching.length === 1 && Number.isSafeInteger(matching[0].rank) && matching[0].rank > 0 ? matching[0].rank : null;
    result.ranking = rank === null
      ? unknownRanking(genreId, ranking.reason ?? "RANK_NOT_OBSERVED")
      : { status: "CONFIRMED", genreId, rank, observedAt: new Date(now()).toISOString(), reasonCode: null };
  }
  return result;
}
