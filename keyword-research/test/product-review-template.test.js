import assert from "node:assert/strict";
import test from "node:test";
import { renderProductReviewHtml } from "../product-review-template.js";

const listing = "https://item.rakuten.co.jp/fixture-shop/fixture-model/";
const affiliate = `https://hb.afl.rakuten.co.jp/hgc/test-only/?pc=${encodeURIComponent(listing)}`;
const checkedAt = "2026-12-06T01:30:00Z";
const taxed = (yen) => ({ yen, tax: "INCLUDED" });
const offer = {
  shop: "テスト店舗", itemUrl: listing, checkedAt,
  itemPrice: taxed(2700), shipping: taxed(600), region: "東京都", stock: "IN_STOCK",
};
const product = {
  title: "テスト製品の対応機種と価格", name: "試験用 & 製品", summary: "対応機種を選ぶ前に確認します。",
  checkedAt, fit: "型式が一致する機器を使用している人",
  highlights: ["純正品", "2個入り"], offers: [offer],
  comparisons: ["単品と2個セットを比較"], notes: ["取扱説明書を確認"],
  sources: [{ label: "試験出典", href: "https://example.com/evidence" }],
};
const quote = {
  origin: "CHECKOUT", arrivalDate: "2026-12-27", quantity: 1,
  surcharge: taxed(0), surchargeTerms: "表示の配送先・着日・数量で追加料金なしを確認。",
  checkoutTotal: taxed(3300),
};
const renderOffer = (changes) => renderProductReviewHtml({ ...product, offers: [{ ...offer, ...changes }] });
const unknownTotal = /<dt>支払総額<\/dt><dd><strong>未確定（購入画面で確認）<\/strong>/;

test("single product review renders a mobile viewport, verification time and no live scripts or index flag", () => {
  const html = renderProductReviewHtml(product);
  assert.equal(html, renderProductReviewHtml(product));
  assert.match(html, /name="viewport"/);
  assert.match(html, /name="robots" content="noindex,nofollow"/);
  assert.match(html, /2026年12月6日.*10:30 JST/);
  assert.match(html, /税込2,700円/);
  assert.match(html, unknownTotal);
  assert.match(html, /試験用 &amp; 製品/);
  assert.doesNotMatch(html, /<script|<iframe|PropertyValue|rel="canonical"|og:image/);
  assert.ok(html.indexOf("広告・PR") < html.indexOf(listing));
});

test("missing prices, stock and delivery are disclosed without implying a zero value or guaranteed delivery", () => {
  const html = renderProductReviewHtml({ ...product, offers: [{ shop: offer.shop, itemUrl: listing }] });
  assert.match(html, /<dt>通常送料<\/dt><dd>未確認/);
  assert.match(html, /<dt>追加料金<\/dt><dd>未確認/);
  assert.match(html, unknownTotal);
  assert.match(html, /<dt>在庫<\/dt><dd>未確認/);
  assert.match(html, /納期・条件<\/dt><dd>未確認/);
  assert.match(html, /指定できる着日、送料・追加料金を含む支払総額/);
  assert.doesNotMatch(html, /0円|sponsored noopener|送料無料|年内到着/);
});

test("complete offer observations require time and shipping numbers require a region", () => {
  assert.throws(() => renderOffer({ checkedAt: null }), /OFFER_OBSERVED_DATE_REQUIRED/);
  assert.throws(() => renderOffer({ region: null }), /DELIVERY_REGION_REQUIRED/);
  assert.throws(() => renderOffer({ checkedAt: "2026-11-31" }), /INVALID_REVIEW_DATE/);
  assert.throws(() => renderOffer({ itemPrice: taxed(-1) }), /INVALID_REVIEW_PRICE/);
  const dated = renderOffer({ checkedAt: "2026-12-06" });
  assert.match(dated, /2026年12月6日（時刻未記録）/);
});

test("Kouragumi year-end surcharge is separate and included once in a scoped checkout fixture", () => {
  const html = renderOffer({
    ...quote,
    shop: "甲羅組（テスト用の購入条件）",
    itemUrl: "https://item.rakuten.co.jp/kouragumi/100005/",
    itemPrice: taxed(5400),
    shipping: taxed(0),
    surcharge: taxed(300),
    surchargeTerms: "2026年12月27日〜2027年1月3日着、配送先1件につき税込300円。",
    checkoutTotal: taxed(5700),
  });
  assert.match(html, /<dt>商品価格<\/dt><dd>税込5,400円<\/dd>/);
  assert.match(html, /<dt>通常送料<\/dt><dd>税込0円<\/dd>/);
  assert.match(html, /<dt>追加料金<\/dt><dd>税込300円<p>2026年12月27日〜2027年1月3日着、配送先1件につき税込300円。/);
  assert.match(html, /<dt>支払総額<\/dt><dd><strong>税込5,700円<\/strong>/);
  assert.match(html, /<dt>配送先<\/dt><dd>東京都<\/dd>/);
  assert.match(html, /<dt>着日<\/dt><dd>2026年12月27日<\/dd>/);
  assert.match(html, /<dt>数量<\/dt><dd>1点<\/dd>/);
  assert.match(html, /購入画面の確認 <time datetime="2026-12-06T01:30:00Z">2026年12月6日.*10:30 JST/);
});

test("unknown surcharge and listing-only prices cannot establish a payment total", () => {
  assert.match(renderOffer({ ...quote, surcharge: null }), unknownTotal);
  assert.match(renderOffer({ ...quote, shipping: null }), unknownTotal);
  assert.match(renderOffer({ ...quote, checkoutTotal: null }), unknownTotal);
  const listingOnly = renderOffer({ ...quote, origin: "LISTING", surcharge: taxed(300) });
  assert.match(listingOnly, unknownTotal);
  assert.match(listingOnly, /店舗表示の確認/);
  const confirmedZero = renderOffer(quote);
  assert.match(confirmedZero, /<dt>追加料金<\/dt><dd>税込0円/);
  assert.match(confirmedZero, /<dt>支払総額<\/dt><dd><strong>税込3,300円<\/strong>/);
});

test("tax-exclusive numbers are labeled but are not treated as tax-inclusive totals", () => {
  const html = renderOffer({ ...quote, itemPrice: { yen: 2500, tax: "EXCLUDED" } });
  assert.match(html, /<dt>商品価格<\/dt><dd>税抜2,500円<\/dd>/);
  assert.match(html, unknownTotal);
  assert.throws(() => renderOffer({ itemPrice: { yen: 2500 } }), /REVIEW_TAX_BASIS_REQUIRED/);
});

test("checkout totals require arrival, quantity, timestamp and stated surcharge terms", () => {
  assert.throws(() => renderOffer({ ...quote, arrivalDate: null }), /CHECKOUT_SCOPE_REQUIRED/);
  assert.throws(() => renderOffer({ ...quote, quantity: null }), /CHECKOUT_SCOPE_REQUIRED/);
  assert.throws(() => renderOffer({ ...quote, checkedAt: "2026-12-06" }), /CHECKOUT_SCOPE_REQUIRED/);
  assert.throws(() => renderOffer({ ...quote, surchargeTerms: null }), /SURCHARGE_TERMS_REQUIRED/);
  assert.throws(() => renderOffer({ ...quote, arrivalDate: "2026-12-32" }), /INVALID_REVIEW_DATE/);
  assert.throws(() => renderOffer({ ...quote, checkoutTotal: taxed(3350) }), /CHECKOUT_TOTAL_MISMATCH/);
});

test("confirmed product affiliate links carry sponsored and unverified redirect targets are rejected", () => {
  const render = (value) => renderProductReviewHtml({ ...product, offers: [{ ...offer, affiliateUrl: value }] });
  assert.match(render(affiliate), /rel="sponsored noopener noreferrer"/);
  const differentItem = encodeURIComponent("https://item.rakuten.co.jp/fixture-shop/different-model/");
  assert.throws(() => render(affiliate + `&m=${differentItem}`), /AFFILIATE_ITEM_MISMATCH/);
  assert.throws(() => render(affiliate + `&pc=${differentItem}`), /AFFILIATE_ITEM_MISMATCH/);
  assert.throws(() => render("https://a.r10.to/unverified"), /AFFILIATE_ITEM_MISMATCH/);
  assert.throws(() => render("javascript:alert(1)"), /INVALID_REVIEW_URL/);
});

test("sold-out listings do not receive a purchase CTA", () => {
  const html = renderProductReviewHtml({ ...product, offers: [{ ...offer, stock: "SOLD_OUT" }] });
  assert.match(html, /在庫なしの表示/);
  assert.doesNotMatch(html, /href="https:\/\/item\.rakuten/);
});

test("product images require a rights reference and video is rendered as a link", () => {
  const image = { src: "https://example.com/image.jpg", alt: "試験用商品", width: 600, height: 400 };
  assert.throws(() => renderProductReviewHtml({ ...product, image }), /INVALID_REVIEW_URL/);
  const html = renderProductReviewHtml({ ...product,
    image: { ...image, permission: { label: "画像利用条件", href: "https://example.com/rights" } },
    officialVideo: { label: "メーカーの公式動画", href: "https://example.com/video" },
  });
  assert.match(html, /<img[^>]*width="600" height="400"/);
  assert.match(html, /<a href="https:\/\/example\.com\/video"/);
  assert.doesNotMatch(html, /<iframe/);
});

test("copy and link attributes stay escaped and related pages stay in the current site", () => {
  const html = renderProductReviewHtml({ ...product, name: '<img onerror="alert(1)">' });
  assert.match(html, /&lt;img onerror=&quot;alert\(1\)&quot;&gt;/);
  assert.doesNotMatch(html, /<img onerror/);
  assert.throws(() => renderProductReviewHtml({ ...product, related: { label: "外部", href: "https://example.com/" } }), /INVALID_RELATED_PAGE/);
});
