import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { evaluateProductReview } from "../../revenue-foundation/product-review-evidence.js";

const targetUrl = "https://yoshimitsu-20251105.github.io/rakuten-affiliate/articles/kouragumi_10000367.html";
const itemCode = "kouragumi:10000367";
const asOf = "2026-12-07T18:35:00+09:00";
const observedAt = "2026-12-06T23:33:00+09:00";
const pageQuote = "生ずわい蟹600gとボイルタラバ蟹1kgを内容量と下処理で比較しています。";
const html = `<html><head><title>カニの内容量と下処理の比較</title><meta name="viewport" content="width=device-width"></head>
<body><main><h1>カニの内容量と下処理の比較</h1><p>${pageQuote}</p>
<p>比較条件は販売ページの規格です。年末の配送枠と追加料金は配送先を選択してから購入画面でご確認ください。
数量の定義が違う商品は単価のみを比べず、注文時の支払総額を確認してください。</p>
<a href="../rankings/all.html">他の比較記事</a></main></body></html>`;
const targetHash = createHash("sha256").update(html).digest("hex");
const input = { targetUrl, itemCode, asOf, html };
const fact = { observedAt, sourceRef: "https://example.test/independent-observations", evidenceType: "FACT", isSynthetic: false };
const scope = { schemaVersion: 1, targetUrl, itemCode, targetHash };
const comparison = { ...fact, id: "comparison", pageQuote, products: [
  { itemCode, itemUrl: "https://item.rakuten.co.jp/kouragumi/100005/", criteria: { netWeight: "600g", preparation: "生、カット済み" } },
  { itemCode: "sfd-ymt:10000345", itemUrl: "https://item.rakuten.co.jp/sfd-ymt/869808/", criteria: { netWeight: "1kg規格", preparation: "ボイル" } },
] };
const review = (trustedRegister, changes = {}) => evaluateProductReview({ ...input, ...changes }, { trustedRegister });

test("draft-supplied observations, product data and approval flags cannot replace an independent register", () => {
  const { quality, evidenceStatus } = evaluateProductReview({ ...input,
    trustedRegister: { ...scope, observations: [], comparison }, approved: true,
    rawProduct: { title: "商品", updatedAt: observedAt, listedPrice: 5400 } });
  assert.equal(evidenceStatus, "MISSING");
  assert.equal(quality.score, 15);
  assert.equal(quality.threshold, 80);
  assert.equal(quality.status, "UNKNOWN");
  assert.equal(quality.hardGates.requiredEvidence, "UNKNOWN");
});

test("separately verified comparison counts defensible products and criteria at the exact artifact", () => {
  const { quality, evidenceStatus } = review({ ...scope, observations: [], comparison });
  assert.equal(evidenceStatus, "MATCHED");
  assert.equal(quality.score, 30);
  assert.equal(quality.dimensions.comparisonSpecificity.points, 15);
  assert.deepEqual(quality.evidence[0].observation, { pageQuote, comparedProducts: 2, comparisonCriteria: 2 });
  assert.equal(quality.evidence[0].targetHash, targetHash);
  assert.equal(quality.status, "UNKNOWN");
  assert.equal(quality.hardGates.affiliateCompliance, "UNKNOWN");
  assert.equal(quality.hardGates.requiredEvidence, "UNKNOWN");
});

test("changed body, product or target URL invalidates the register even if a comparison quote stayed", () => {
  const register = { ...scope, observations: [], comparison };
  for (const changes of [
    { html: html.replace("購入画面で", "最新の購入画面で") },
    { itemCode: "sfd-ymt:10000345" },
    { targetUrl: targetUrl.replace("kouragumi_10000367", "same-caption-different-article") },
  ]) {
    const { quality, evidenceStatus } = review(register, changes);
    assert.equal(evidenceStatus, "SCOPE_MISMATCH");
    assert.equal(quality.score, 15);
    assert.deepEqual(quality.evidence, []);
  }
});

test("expired, future, synthetic and foreign-hash evidence does not count", () => {
  const original = { ...fact, appliesTo: "originalAnalysis", observation: {
    method: "COMPARATIVE_ANALYSIS", independentInputs: 2, pageQuote, reproducible: true,
  } };
  const observations = [
    { ...original, id: "stale", observedAt: "2026-01-01T00:00:00Z" },
    { ...original, id: "future", observedAt: "2026-12-08T12:00:00+09:00" },
    { ...original, id: "synthetic", isSynthetic: true },
    { ...original, id: "foreign", targetHash: "0".repeat(64) },
  ];
  const { quality } = review({ ...scope, observations });
  assert.equal(quality.score, 15);
  assert.equal(quality.dimensions.originalAnalysis.status, "UNKNOWN");
  assert.deepEqual(quality.evidence, []);
});

test("the Gate still gets independently reviewed analysis and evidence observations", () => {
  const observations = [
    { ...fact, id: "analysis", appliesTo: "originalAnalysis", observation: {
      method: "COMPARATIVE_ANALYSIS", independentInputs: 2, pageQuote, reproducible: true,
    } },
    { ...fact, id: "claims", appliesTo: "evidence", observation: { pageQuote, checkedClaims: 3, supportedClaims: 3 } },
    { ...fact, id: "search", appliesTo: "searchIntentFit", observation: {
      query: "カニ 年末 内容量 比較", reviewedResults: 3, intent: "COMMERCIAL", pageQuote,
    } },
  ];
  const { quality } = review({ ...scope, observations, comparison });
  assert.equal(quality.score, 75);
  assert.equal(quality.hardGates.requiredEvidence, "PASS");
  assert.equal(quality.hardGates.affiliateCompliance, "UNKNOWN");
  assert.equal(quality.hardGates.scaledContentRisk, "UNKNOWN");
  assert.equal(quality.status, "UNKNOWN");
});

test("alias listings and comparisons that omit the selected SKU cannot create observations", () => {
  for (const products of [
    [comparison.products[0], { ...comparison.products[1], itemUrl: "https://item.rakuten.co.jp/kouragumi/100%30%30%35" }],
    [{ ...comparison.products[0], itemCode: "other:1" }, comparison.products[1]],
  ]) {
    const { quality } = review({ ...scope, observations: [], comparison: { ...comparison, products } });
    assert.equal(quality.dimensions.comparisonSpecificity.status, "UNKNOWN");
  }
});

test("unknown comparison values are never counted as known criteria and absent quotes never score", () => {
  const incomplete = { ...comparison, products: [comparison.products[0], {
    ...comparison.products[1], criteria: { netWeight: "UNKNOWN", preparation: "ボイル" },
  }] };
  assert.equal(review({ ...scope, observations: [], comparison: incomplete }).quality.dimensions.comparisonSpecificity.points, 0);
  const unquoted = { ...comparison, pageQuote: "原稿には存在しない発言です。" };
  assert.equal(review({ ...scope, observations: [], comparison: unquoted }).quality.dimensions.comparisonSpecificity.status, "UNKNOWN");
});
