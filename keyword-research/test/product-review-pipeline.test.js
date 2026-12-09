import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { SITE_URL } from "../../lib/site-config.js";
import { prepareProductReview } from "../../revenue-foundation/product-review.js";

const asOf = "2026-12-07T12:00:00+09:00";
const itemCode = "sample:one";
const merchantUrl = "https://item.rakuten.co.jp/sample/one/";
const targetUrl = `${SITE_URL}/articles/example.html`;
const pageQuote = "2種類を内容量と加工方法で比較し、用途ごとの選択肢を案内します。";
const affiliateUrl = `https://hb.afl.rakuten.co.jp/hgc/fixture/?pc=${encodeURIComponent(merchantUrl)}`;
const brief = {
  schemaVersion: 1, itemCode, merchantUrl, targetUrl, shop: "審査用の販売店", quantity: 1,
  editorial: {
    title: "加工方法と内容量を比較する商品案内", name: "試験商品", summary: pageQuote,
    highlights: [pageQuote, "配送先と受取日を注文前に確認してください。"], fit: "用途ごとの違いを確かめたい方。",
    sources: [{ label: "根拠資料", href: "https://example.com/source" }], checkedAt: "2026-12-07",
    related: { label: "既存トップ", href: `${SITE_URL}/` },
    officialVideo: { label: "公式の確認用動画", href: "https://example.com/official-video" },
  },
};
const siteFiles = {
  "articles/example.html": "<html><body>existing article</body></html>",
  "index.html": `<html><body><a href="${targetUrl}">既存記事</a></body></html>`,
  "sitemap.xml": `<urlset><url><loc>${targetUrl}</loc></url></urlset>`,
};
const run = (overrides = {}) => prepareProductReview({ brief, asOf, siteFiles, ...overrides });

function fact(appliesTo, observation) {
  return { id: appliesTo, sourceRef: "review:fixture", observedAt: asOf, evidenceType: "FACT", isSynthetic: false, appliesTo, observation };
}

function register(targetHash) {
  return {
    schemaVersion: 1, targetUrl, itemCode, targetHash,
    observations: [
      fact("searchIntentFit", { query: "試験 比較", reviewedResults: 3, intent: "COMMERCIAL", pageQuote }),
      fact("originalAnalysis", { pageQuote, method: "COMPARATIVE_ANALYSIS", independentInputs: 2, reproducible: true }),
      fact("evidence", { pageQuote, checkedClaims: 2, supportedClaims: 2 }),
      fact("freshness", { checkedAt: asOf, materialFactsCurrent: true }),
      fact("ctaFit", { linkLabel: "楽天市場で在庫・納期を確認", destinationMatches: true }),
      fact("scaledContentRisk", { comparedPages: 3, maxSimilarity: 0.3, doorwayPages: 0, thinPages: 0 }),
    ],
  };
}

test("review artifacts and SNS preview cannot change the site or infer approval", () => {
  const result = run();
  assert.equal(result.report.status, "HOLD");
  assert.equal(result.report.evidenceStatus, "MISSING");
  assert.equal(result.report.quality.score, 15);
  assert.equal(result.report.quality.threshold, 80);
  assert.equal(result.report.seo.checks.sitemapUnique, true);
  assert.match(result.preview, /name="robots" content="noindex,nofollow"/);
  assert.match(result.candidate, /rel="canonical"/);
  assert.match(result.social, /【広告・PR】/);
  assert.match(result.social, /https:\/\/example\.com\/official-video/);
  assert.doesNotMatch(result.preview, /<iframe|<script/);
});

test("validated prices can appear in private previews; candidate and SNS stay price-free", () => {
  const manual = { observedAt: asOf, validUntil: "2026-12-08T00:00:00+09:00", itemPrice: { yen: 1500, tax: "INCLUDED" } };
  const priced = { ...brief, price: manual };
  const active = run({ brief: priced });
  assert.match(active.preview, /税込1,500円/);
  assert.doesNotMatch(active.candidate + active.social, /1,500円/);
  assert.equal(active.report.quality.targetHash, run().report.quality.targetHash);
  const expired = run({ brief: priced, asOf: manual.validUntil });
  assert.doesNotMatch(expired.preview, /1,500円/);
  const failed = run({ brief: priced, collection: { status: "UNKNOWN", reasonCode: "REQUEST_FAILED" } });
  assert.equal(failed.report.price.status, "UNKNOWN");
  assert.doesNotMatch(failed.preview, /1,500円/);
  assert.throws(() => run({ brief: { ...brief, editorial: { ...brief.editorial, title: "早割１５，２００円" } } }), /STATIC_PRICE_OR_PROMO_CLAIM/);
});

test("approved hash-bound observations reach 80 while modified bytes or broken sitemap hold", () => {
  const withLink = { ...brief, affiliateUrl };
  const candidate = run({ brief: withLink });
  const independent = register(candidate.report.quality.targetHash);
  const result = run({ brief: withLink, trustedRegister: independent });
  assert.equal(result.report.evidenceStatus, "MATCHED");
  assert.equal(result.report.quality.score, 80);
  assert.equal(result.report.seo.status, "PASS");
  assert.equal(result.report.status, "READY_FOR_APPROVAL");
  const changed = { ...withLink, editorial: { ...brief.editorial, fit: "比較を始める方向けです。" } };
  assert.equal(run({ brief: changed, trustedRegister: independent }).report.evidenceStatus, "SCOPE_MISMATCH");
  assert.equal(run({ brief: changed, trustedRegister: independent }).report.status, "HOLD");
  assert.equal(run({ brief: withLink, trustedRegister: independent, siteFiles: { ...siteFiles, "sitemap.xml": "<urlset/>" } }).report.status, "HOLD");
});

test("configured GA4 is added only to the reviewable release bytes and needs a matching approval hash", () => {
  const withLink = { ...brief, affiliateUrl };
  const untracked = run({ brief: withLink });
  const withMeasurement = run({ brief: withLink, gaMeasurementId: "G-FIXTURE123",
    trustedRegister: register(untracked.report.quality.targetHash) });
  assert.match(withMeasurement.candidate, /affiliate_click/);
  assert.match(withMeasurement.candidate, /googletagmanager\.com\/gtag\/js\?id=G-FIXTURE123/);
  assert.doesNotMatch(withMeasurement.preview + withMeasurement.social, /affiliate_click|G-FIXTURE123/);
  assert.notEqual(withMeasurement.report.quality.targetHash, untracked.report.quality.targetHash);
  assert.equal(withMeasurement.report.evidenceStatus, "SCOPE_MISMATCH");
  assert.equal(withMeasurement.report.status, "HOLD");
  assert.doesNotMatch(run({ gaMeasurementId: "G-FIXTURE123" }).candidate, /affiliate_click|G-FIXTURE123/);
});

test("the real template's comparison after a nested offer card can supply verified evidence", () => {
  const quote = "カット済みの生とボイル済みを、加工方法と内容量の表示で比べます。";
  const withComparison = { ...brief, editorial: { ...brief.editorial, comparisons: [quote] } };
  const first = run({ brief: withComparison });
  assert.equal(first.report.quality.score, 15);
  assert.match(first.candidate, /<section class="offer">/);
  assert.ok(first.candidate.indexOf('id="offer-title"') < first.candidate.indexOf(quote));
  const trustedRegister = {
    ...register(first.report.quality.targetHash),
    observations: [],
    comparison: { ...fact("comparisonSpecificity", {}), pageQuote: quote, products: [
      { itemCode, itemUrl: merchantUrl, criteria: { processing: "生", weight: "600g" } },
      { itemCode: "other:two", itemUrl: "https://item.rakuten.co.jp/other/two/", criteria: { processing: "ボイル", weight: "1kg" } },
    ] },
  };
  const evaluated = run({ brief: withComparison, trustedRegister });
  assert.equal(evaluated.report.quality.dimensions.comparisonSpecificity.points, 15);
  assert.equal(evaluated.report.quality.score, 30);
  assert.equal(evaluated.report.status, "HOLD");
});

test("mismatched catalog data and legacy mobile links cannot pass preflight", () => {
  const collection = { status: "CONFIRMED", itemCode, itemUrl: "https://item.rakuten.co.jp/sample/bad/", affiliateUrl };
  const wrong = run({ collection });
  assert.equal(wrong.report.catalogStatus, "UNKNOWN");
  assert.equal(wrong.report.catalog, null);
  assert.equal(wrong.report.affiliateLink, "UNKNOWN");
  const mobile = affiliateUrl + "&m=" + encodeURIComponent("http://m.rakuten.co.jp/sample/i/123/");
  assert.equal(run({ brief: { ...brief, affiliateUrl: mobile } }).report.status, "HOLD");
  assert.throws(() => run({ brief: { ...brief, itemCode: "other:one" } }), /PRODUCT_SHOP_MISMATCH/);
});

test("an unavailable catalog item remains on hold even if review evidence previously met every gate", () => {
  const withLink = { ...brief, affiliateUrl };
  const first = run({ brief: withLink });
  const trustedRegister = register(first.report.quality.targetHash);
  const collection = { status: "CONFIRMED", itemCode, itemUrl: merchantUrl, availability: "UNAVAILABLE" };
  const result = run({ brief: withLink, trustedRegister, collection });
  assert.equal(result.report.quality.status, "PASS");
  assert.equal(result.report.status, "HOLD");
  assert.deepEqual(result.report.blockers, ["CATALOG_UNAVAILABLE"]);
});

const entry = fileURLToPath(new URL("../../revenue-foundation/product-review-cli.js", import.meta.url));

test("CLI produces private, non-overwritable artifacts and reports missing live authorization without a token log", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "product-review-cli-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const input = join(home, "input.json");
  await writeFile(input, JSON.stringify(brief));
  const env = { ...process.env };
  for (const name of ["RAKUTEN_APP_ID", "RAKUTEN_SECRET", "RAKUTEN_AFFILIATE_ID"]) delete env[name];
  const call = spawnSync(process.execPath, [entry, input, home, "fixture", "--live"], { env, encoding: "utf8" });
  assert.equal(call.status, 0, call.stderr);
  assert.equal(call.stdout.trim(), "HOLD");
  const data = JSON.parse(await readFile(join(home, "fixture", "review.json"), "utf8"));
  assert.equal(data.catalogReason, "AUTH_MISSING");
  assert.match(await readFile(join(home, "fixture", "review.html"), "utf8"), /noindex,nofollow/);
  assert.equal(spawnSync(process.execPath, [entry, input, home, "fixture"], { encoding: "utf8" }).status, 1);
});

test("CLI redacts authenticated transport errors, reflected values, and credential-bearing input before saving", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "product-review-redaction-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const input = join(home, "input.json");
  await writeFile(input, JSON.stringify(brief));
  const mock = join(home, "mock.mjs");
  await writeFile(mock, `
globalThis.fetch = async (url, options) => {
  const key = process.env.RAKUTEN_SECRET;
  if (url.searchParams.has("accessKey") || new Headers(options.headers).has("Authorization") ||
      options.headers.accessKey !== key || options.redirect !== "error") {
    throw new Error("credential in transport: " + url + key);
  }
  if (url.searchParams.has("affiliateId")) {
    return Response.json({errors: {errorMessage: key + process.env.RAKUTEN_AFFILIATE_ID}});
  }
  const item = {
    itemCode: url.searchParams.get("itemCode"), itemUrl: ${JSON.stringify(merchantUrl)},
    itemName: process.env.RAKUTEN_APP_ID, availability: 1,
    mediumImageUrls: [{imageUrl: "https://image.rakuten.co.jp/?echo=" + encodeURIComponent(encodeURIComponent(key))}],
  };
  return Response.json({Items: [{Item:item}]});
};
`);
  const keys = { RAKUTEN_APP_ID: "test-app-private-value", RAKUTEN_SECRET: "test-access+/private",
    RAKUTEN_AFFILIATE_ID: "test-affiliate-private-value" };
  const env = { ...process.env, ...keys };
  const args = ["--import", pathToFileURL(mock).href, entry, input, home];
  const call = spawnSync(process.execPath, [...args, "safe-live", "--live"], { env, encoding: "utf8" });
  assert.equal(call.status, 0, call.stderr);
  assert.equal(call.stdout.trim(), "HOLD");
  const runPath = join(home, "safe-live");
  const json = JSON.parse(await readFile(join(runPath, "review.json"), "utf8"));
  assert.equal(json.catalogStatus, "OBSERVED");
  assert.equal(json.catalog.affiliateReasonCode, "API_ERROR");
  assert.equal(json.catalog.itemName, null);
  assert.deepEqual(json.catalog.images, []);
  const files = ["review.html", "approval-candidate.txt", "review.json", "sns-review.txt"];
  const output = [call.stdout, call.stderr, ...await Promise.all(files.map((name) => readFile(join(runPath, name), "utf8")))].join("\n");
  for (const key of Object.values(keys)) {
    assert.ok(!output.includes(key));
    assert.ok(!output.includes(encodeURIComponent(key)));
    assert.ok(!output.includes(encodeURIComponent(encodeURIComponent(key))));
  }

  await writeFile(input, JSON.stringify({ ...brief, editorial: { ...brief.editorial, summary: keys.RAKUTEN_SECRET } }));
  const refused = spawnSync(process.execPath, [...args, "unsafe-input"], { env, encoding: "utf8" });
  assert.equal(refused.status, 1);
  assert.equal(refused.stdout, "");
  assert.equal(refused.stderr.trim(), "PRODUCT_REVIEW_FAILED");
  await assert.rejects(readFile(join(home, "unsafe-input", "review.json")), { code: "ENOENT" });
});

test("CLI output in a different Git worktree is also refused", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "product-review-git-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const input = join(home, "input.json");
  await writeFile(input, JSON.stringify(brief));
  const repo = join(home, "other");
  await mkdir(repo);
  execFileSync("git", ["init", "-q", repo]);
  const denied = spawnSync(process.execPath, [entry, input, repo, "fixture"], { encoding: "utf8" });
  assert.equal(denied.status, 1);
  assert.equal(denied.stderr.trim(), "PRODUCT_REVIEW_FAILED");
});
