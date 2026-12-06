import assert from "node:assert/strict";
import test from "node:test";
import { renderProductReviewHtml } from "../product-review-template.js";

const listing = "https://item.rakuten.co.jp/fixture-shop/fixture-model/";
const affiliate = `https://hb.afl.rakuten.co.jp/hgc/test-only/?pc=${encodeURIComponent(listing)}`;
const checkedAt = "2026-12-06T01:30:00Z";
const offer = { shop: "テスト店舗", itemUrl: listing, checkedAt, priceYen: 2700, shippingYen: 600, region: "東京都", stock: "IN_STOCK" };
const product = {
  title: "テスト製品の対応機種と価格", name: "試験用 & 製品", summary: "対応機種を選ぶ前に確認します。",
  checkedAt, fit: "型式が一致する機器を使用している人",
  highlights: ["純正品", "2個入り"], offers: [offer],
  comparisons: ["単品と2個セットを比較"], notes: ["取扱説明書を確認"],
  sources: [{ label: "試験出典", href: "https://example.com/evidence" }],
};

test("single product review renders a mobile viewport, verification time and no live scripts or index flag", () => {
  const html = renderProductReviewHtml(product);
  assert.equal(html, renderProductReviewHtml(product));
  assert.match(html, /name="viewport"/);
  assert.match(html, /name="robots" content="noindex,nofollow"/);
  assert.match(html, /2026年12月6日.*10:30 JST/);
  assert.match(html, /3,300円/);
  assert.match(html, /試験用 &amp; 製品/);
  assert.doesNotMatch(html, /<script|<iframe|PropertyValue|rel="canonical"|og:image/);
  assert.ok(html.indexOf("広告・PR") < html.indexOf(listing));
});

test("missing prices, stock and delivery are disclosed without implying a zero value or guaranteed delivery", () => {
  const html = renderProductReviewHtml({ ...product, offers: [{ shop: offer.shop, itemUrl: listing }] });
  assert.match(html, /<dt>送料込み<\/dt><dd><strong>未確認/);
  assert.match(html, /<dt>在庫<\/dt><dd>未確認/);
  assert.match(html, /納期・条件<\/dt><dd>未確認/);
  assert.match(html, /指定できる着日、送料・追加料金を含む支払総額/);
  assert.doesNotMatch(html, /0円|sponsored noopener|送料無料|年内到着/);
});

test("complete offer observations require time and shipping numbers require a region", () => {
  const render = (changes) => renderProductReviewHtml({ ...product, offers: [{ ...offer, ...changes }] });
  assert.throws(() => render({ checkedAt: null }), /OFFER_OBSERVED_DATE_REQUIRED/);
  assert.throws(() => render({ region: null }), /DELIVERY_REGION_REQUIRED/);
  assert.throws(() => render({ checkedAt: "2026-11-31" }), /INVALID_REVIEW_DATE/);
  assert.throws(() => render({ priceYen: -1 }), /INVALID_REVIEW_PRICE/);
  const dated = render({ checkedAt: "2026-12-06" });
  assert.match(dated, /2026年12月6日（時刻未記録）/);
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
