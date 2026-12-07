import assert from "node:assert/strict";
import test from "node:test";
import { collectRakutenProduct } from "../../revenue-foundation/rakuten-product-provider.js";

const ITEM_CODE = "sample-merchant:10000123";
const ITEM_URL = "https://item.rakuten.co.jp/sample-merchant/listing-123/";
const AFFILIATE_URL = `https://hb.afl.rakuten.co.jp/hgc/fixture/?pc=${encodeURIComponent(ITEM_URL)}`;
const NOW = "2026-12-07T10:00:00.000Z";
const credentials = { applicationId: "fixture-application-secret", accessKey: "fixture-access-secret", affiliateId: "fixture-affiliate-id" };
const item = {
  itemCode: ITEM_CODE, itemName: "試験用カニ・品番 ZX-1", itemUrl: ITEM_URL,
  janCode: "4951272019497", modelNumber: "ZX-1", itemPrice: 15200, taxFlag: 0, postageFlag: 0,
  availability: 1, affiliateUrl: AFFILIATE_URL, affiliateRate: 4.5,
  mediumImageUrls: [{ imageUrl: "https://thumbnail.image.rakuten.co.jp/@0_mall/sample-merchant/photo.jpg?_ex=128x128" }],
};

function payload(...items) {
  return { Items: items.map((Item) => ({ Item })) };
}

function ok(data) {
  return { ok: true, status: 200, json: async () => data };
}

function collect(request, overrides = {}) {
  return collectRakutenProduct({ itemCode: ITEM_CODE, credentials, request, now: () => NOW, ...overrides });
}

const noTraffic = async () => { throw new Error("NETWORK_SHOULD_NOT_BE_CALLED"); };

test("official item and ranking requests preserve exact codes and redact credentials from observations", async () => {
  const requests = [];
  const result = await collect(async (url, options) => {
    requests.push({ url, options });
    return requests.length === 1 ? ok(payload(item)) : ok(payload({ itemCode: ITEM_CODE, rank: 8 }));
  }, { rankingGenreId: 214058 });
  assert.deepEqual(requests.map(({ url }) => url.origin + url.pathname), [
    "https://openapi.rakuten.co.jp/ichibams/api/IchibaItem/Search/20260701",
    "https://openapi.rakuten.co.jp/ichibaranking/api/IchibaItem/Ranking/20220601",
  ]);
  assert.equal(requests[0].url.searchParams.get("itemCode"), ITEM_CODE);
  assert.equal(requests[1].url.searchParams.get("genreId"), "214058");
  assert.equal(requests[1].url.searchParams.get("period"), "realtime");
  for (const { url, options } of requests) {
    assert.equal(url.searchParams.get("applicationId"), credentials.applicationId);
    assert.equal(url.searchParams.get("affiliateId"), credentials.affiliateId);
    assert.equal(options.headers.accessKey, credentials.accessKey);
    assert.equal(options.redirect, "error");
  }
  assert.equal(result.status, "CONFIRMED");
  assert.equal(result.observedAt, NOW);
  assert.equal(result.itemName, item.itemName);
  assert.equal(result.itemUrl, ITEM_URL);
  assert.equal(result.janCode, "4951272019497");
  assert.equal(result.modelNumber, "ZX-1");
  assert.deepEqual(result.itemPrice, { yen: 15200, tax: "INCLUDED" });
  assert.equal(result.shippingIncluded, true);
  assert.equal(result.availability, "AVAILABLE");
  assert.equal(result.checkout, null);
  assert.equal(result.affiliateUrl, AFFILIATE_URL);
  assert.equal(result.affiliateRate, 4.5);
  assert.equal(result.appliedAffiliateRate, null);
  assert.equal(result.images[0].permission, "UNKNOWN");
  assert.equal(result.images[0].termsUrl, "https://affiliate.rakuten.co.jp/guides/rule/");
  assert.deepEqual(result.ranking, { status: "CONFIRMED", genreId: "214058", rank: 8, observedAt: NOW, reasonCode: null });
  for (const value of Object.values(credentials)) assert.ok(!JSON.stringify(result).includes(value));
});

test("missing credentials do not make an anonymous request or fall back to fixtures", async () => {
  let requested = false;
  const result = await collect(async () => { requested = true; return ok(payload(item)); }, { credentials: {}, rankingGenreId: 1 });
  assert.equal(requested, false);
  assert.equal(result.reasonCode, "AUTH_MISSING");
  assert.equal(result.status, "UNKNOWN");
  assert.equal(result.availability, "UNKNOWN");
  assert.equal(result.itemPrice, null);
  assert.equal(result.ranking.rank, null);
  assert.equal(result.observedAt, null);
});

test("missing optional affiliate ID still retrieves the item but does not use an unrequested tracking URL", async () => {
  const result = await collect(async (url) => {
    assert.equal(url.searchParams.has("affiliateId"), false);
    return ok(payload(item));
  }, { credentials: { ...credentials, affiliateId: undefined } });
  assert.equal(result.status, "CONFIRMED");
  assert.equal(result.affiliateUrl, null);
  assert.equal(result.affiliateRate, 4.5);
  assert.equal(result.appliedAffiliateRate, null);
  assert.equal(result.ranking.reasonCode, "NOT_REQUESTED");
});

test("missing flags and optional identifiers stay unknown instead of using product titles and numeric coercion", async () => {
  const row = { ...item, itemPrice: "15000", taxFlag: undefined, availability: "1", postageFlag: undefined,
    janCode: "4951272019498", modelNumber: undefined, affiliateRate: "4.5" };
  const result = await collect(async () => ok(payload(row)));
  assert.equal(result.status, "CONFIRMED");
  assert.equal(result.janCode, null);
  assert.equal(result.modelNumber, null);
  assert.equal(result.itemPrice, null);
  assert.equal(result.availability, "UNKNOWN");
  assert.equal(result.shippingIncluded, null);
  assert.equal(result.affiliateRate, null);
});

test("tax-exclusive, shipping-excluded, unavailable and exact zero commission are preserved as separate observations", async () => {
  const row = { ...item, itemPrice: 5000, taxFlag: 1, availability: 0, postageFlag: 1, affiliateRate: 0 };
  const result = await collect(async () => ok(payload(row)));
  assert.deepEqual(result.itemPrice, { yen: 5000, tax: "EXCLUDED" });
  assert.equal(result.availability, "UNAVAILABLE");
  assert.equal(result.shippingIncluded, false);
  assert.equal(result.affiliateRate, 0);
  assert.equal(result.appliedAffiliateRate, null);
  assert.equal(result.checkout, null);
});

test("never uses a wrong, shortened, duplicate PC or non-Rakuten tracking destination", async () => {
  const urls = [
    "https://a.r10.to/opaque",
    AFFILIATE_URL.replace("listing-123", "listing-999"),
    `${AFFILIATE_URL}&pc=${encodeURIComponent(ITEM_URL)}`,
    AFFILIATE_URL.replace("hb.afl.rakuten.co.jp", "tracking.example.com"),
  ];
  for (const affiliateUrl of urls) {
    const result = await collect(async () => ok(payload({ ...item, affiliateUrl })));
    assert.equal(result.affiliateUrl, null);
  }
});

test("credentials appearing in an error or reflected response text do not reach the result", async () => {
  const fail = await collect(async () => { throw new Error(`client ${credentials.accessKey}`); });
  assert.equal(fail.reasonCode, "REQUEST_FAILED");
  const remote = await collect(async () => ok({ error: credentials.accessKey, error_description: credentials.applicationId }));
  assert.equal(remote.reasonCode, "API_ERROR");
  const reflected = await collect(async () => ok(payload({ ...item,
    itemName: `reflected ${credentials.accessKey}`,
    smallImageUrls: [{ imageUrl: `https://image.rakuten.co.jp/echo?token=${credentials.applicationId}` }],
    affiliateUrl: `${AFFILIATE_URL}&credential=${credentials.accessKey}`,
  })));
  assert.equal(reflected.itemName, null);
  assert.equal(reflected.images.length, 1);
  assert.equal(reflected.affiliateUrl, null);
  for (const result of [fail, remote, reflected]) {
    assert.ok(!JSON.stringify(result).includes(credentials.accessKey));
    assert.ok(!JSON.stringify(result).includes(credentials.applicationId));
  }
});

test("empty, contradictory and malformed item responses cannot stand in for an exact item", async () => {
  for (const [data, reason] of [[payload(), "ITEM_NOT_FOUND"], [payload(item, item), "ITEM_MISMATCH"],
    [payload({ ...item, itemCode: "sample-merchant:10000999" }), "ITEM_MISMATCH"], [{ Items: [null] }, "INVALID_RESPONSE"]]) {
    const result = await collect(async () => ok(data));
    assert.equal(result.status, "UNKNOWN");
    assert.equal(result.reasonCode, reason);
    assert.equal(result.itemPrice, null);
  }
});

test("ranking failures and absence are unknown independently of a successfully observed product", async () => {
  for (const [rankingResponse, reason] of [[{ ok: false, status: 403 }, "AUTH_REJECTED"],
    [{ ok: false, status: 429 }, "HTTP_ERROR"],
    [ok(payload({ itemCode: "sample-merchant:10000999", rank: 1 })), "RANK_NOT_OBSERVED"],
    [ok(payload({ itemCode: ITEM_CODE, rank: 0 })), "RANK_NOT_OBSERVED"]]) {
    const result = await collect(async (url) => url.pathname.includes("Search") ? ok(payload(item)) : rankingResponse,
      { rankingGenreId: "214058" });
    assert.equal(result.status, "CONFIRMED");
    assert.equal(result.ranking.status, "UNKNOWN");
    assert.equal(result.ranking.reasonCode, reason);
    assert.equal(result.ranking.rank, null);
  }
});

test("mis-scoped lookup input is rejected before transport", async () => {
  await assert.rejects(collect(noTraffic, { itemCode: "https://example.com/" }), /INVALID_RAKUTEN_ITEM_CODE/);
  await assert.rejects(collect(noTraffic, { rankingGenreId: "214058&affiliateId=bad" }), /INVALID_RAKUTEN_GENRE_ID/);
});
