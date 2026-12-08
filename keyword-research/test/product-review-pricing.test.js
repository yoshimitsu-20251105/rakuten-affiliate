import assert from "node:assert/strict";
import test from "node:test";
import { hasFixedPriceClaim, resolveProductReviewPrice } from "../../revenue-foundation/product-review-pricing.js";

const itemCode = "kanidokoro:10000048";
const merchantUrl = "https://item.rakuten.co.jp/kanidokoro/060/";
const asOf = "2026-12-07T19:00:00+09:00";
const itemPrice = { yen: 15200, tax: "INCLUDED" };
const observedAt = "2026-12-07T18:35:00+09:00";
const manual = { itemPrice, observedAt, validUntil: "2026-12-10T00:00:00+09:00", itemCode, merchantUrl };
const collection = {
  status: "CONFIRMED", itemCode, itemUrl: merchantUrl.slice(0, -1), itemPrice, observedAt: "2026-12-07T10:34:58.291Z",
  availability: "AVAILABLE", saleWindow: { status: "NOT_SPECIFIED", startsAt: null, endsAt: null },
};
const unknown = { itemPrice: null, observedAt: null, status: "UNKNOWN" };
const resolve = (changes = {}) => resolveProductReviewPrice({ asOf, itemCode, merchantUrl, manual, ...changes });

test("manual preview price requires a confirmed window and disappears at its JST boundary", () => {
  assert.deepEqual(resolve(), { itemPrice, observedAt: "2026-12-07T09:35:00Z", status: "MANUAL" });
  assert.deepEqual(resolve({ asOf: "2026-12-09T23:59:59.999+09:00" }).itemPrice, itemPrice);
  assert.deepEqual(resolve({ asOf: "2026-12-09T15:00:00Z" }), unknown);
  assert.deepEqual(resolve({ asOf: "2026-12-10T00:00:01+09:00" }), unknown);
  assert.deepEqual(resolve({ manual: { ...manual, validUntil: null } }), unknown);
  assert.deepEqual(resolve({ manual: { ...manual, observedAt: "2026-12-08T00:00:00+09:00" } }), unknown);
});

test("manual price rejects incomplete tax and inconsistent merchant scope", () => {
  assert.deepEqual(resolve({ manual: { ...manual, itemPrice: { yen: 15200 } } }), unknown);
  assert.deepEqual(resolve({ manual: { ...manual, itemPrice: { yen: -1, tax: "INCLUDED" } } }), unknown);
  assert.deepEqual(resolve({ manual: { ...manual, isSynthetic: true } }), unknown);
  assert.deepEqual(resolve({ manual: { ...manual, itemCode: "kanidokoro:9999" } }), unknown);
  assert.deepEqual(resolve({ manual: { ...manual, merchantUrl: "https://item.rakuten.co.jp/kanidokoro/428/" } }), unknown);
  assert.deepEqual(resolve({ itemCode: "kouragumi:10000048" }), unknown);
});

test("price clocks require actual calendar dates, HH:MM:SS, and explicit timezone", () => {
  for (const invalid of ["2026-12-07", "2026-12-07T19:00:00", "2026-12-07T24:00:00Z",
    "2026-11-31T23:00:00Z", "2026-12-07T19:00:00+09:60"]) {
    assert.deepEqual(resolve({ asOf: invalid }), unknown);
    assert.deepEqual(resolve({ manual: { ...manual, observedAt: invalid } }), unknown);
  }
});

test("live exact-SKU observations do not fall back to manual on failure", () => {
  assert.deepEqual(resolve({ asOf: "2026-12-07T10:35:00Z", collection }),
    { itemPrice, observedAt: "2026-12-07T10:34:58Z", status: "API" });
  assert.deepEqual(resolve({ collection: null }), unknown);
  assert.deepEqual(resolve({ collection: { ...collection, status: "UNKNOWN" } }), unknown);
  assert.deepEqual(resolve({ collection: { ...collection, itemPrice: null } }), unknown);
  assert.deepEqual(resolve({ collection: { ...collection, isSynthetic: true } }), unknown);
  assert.deepEqual(resolve({ collection: { ...collection, itemCode: "kanidokoro:10001780" } }), unknown);
  for (const itemUrl of ["https://item.rakuten.co.jp/kanidokoro/428/", merchantUrl + "?redirect=true",
    merchantUrl + "\n", "https://item.rakuten.co.jp.example.org/kanidokoro/060/"]) {
    assert.deepEqual(resolve({ collection: { ...collection, itemUrl } }), unknown);
  }
});

test("API snapshots must not be future dated or 24 hours old, including fractions", () => {
  assert.deepEqual(resolve({ asOf: "2026-12-07T10:34:58.290Z", collection }), unknown);
  assert.equal(resolve({ asOf: "2026-12-07T10:34:58.291Z", collection }).status, "API");
  assert.equal(resolve({ asOf: "2026-12-08T10:34:58.290Z", collection }).status, "API");
  assert.deepEqual(resolve({ asOf: "2026-12-08T10:34:58.291Z", collection }), unknown);
});

test("live preview stops displaying the price when sales close before the observation expires", () => {
  const saleWindow = { status: "OBSERVED", startsAt: null, endsAt: "2026-12-07T11:30:00Z" };
  const current = { ...collection, saleWindow };
  assert.equal(resolve({ asOf: "2026-12-07T11:29:59Z", collection: current }).status, "API");
  assert.deepEqual(resolve({ asOf: saleWindow.endsAt, collection: current }), unknown);
  assert.deepEqual(resolve({ collection: { ...collection, availability: "UNAVAILABLE" } }), unknown);
  assert.deepEqual(resolve({ collection: { ...collection, saleWindow: { status: "TIMEZONE_UNKNOWN" } } }), unknown);
});

test("release copy detects currency and sales claims while retaining model and year identifiers", () => {
  for (const text of ["税込１５，２００ 円", "¥ 15,200", "JPY 15200", "一万五千二百円",
    "５％ＯＦＦ", "15\u200b,200円", "期間限定価格", "送料無料", "早割中"]) {
    assert.equal(hasFixedPriceClaim(text), true, text);
  }
  for (const text of ["H060522の2個セット", "2027年お届けのおせち30品目",
    "最新の価格は、商品ページでご確認ください。", "クーポンの適用条件は購入画面で確認してください。"]) {
    assert.equal(hasFixedPriceClaim(text), false, text);
  }
});
