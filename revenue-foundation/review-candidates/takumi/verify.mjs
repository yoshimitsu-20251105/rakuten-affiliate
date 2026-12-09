import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateQuality } from "../../quality-gate.js";
import { checkProductPublication, isProductAffiliateLink } from "../../product-publication-seo.js";

const report = JSON.parse(readFileSync(new URL("./review.json", import.meta.url), "utf8"));
const preview = readFileSync(new URL("./review.html", import.meta.url), "utf8");
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const robots = '<meta name="robots" content="noindex,nofollow">\n';
const notice = '<p class="draft">公開前レビュー用</p>\n';
assert.equal(preview.split(robots).length, 2);
assert.equal(preview.split(notice).length, 2);
const candidate = preview.replace(robots, "").replace(notice, "");
assert.equal(sha256(preview), report.artifacts.previewSha256);
assert.equal(sha256(candidate), report.artifacts.releaseCandidateSha256);
assert.equal(sha256(candidate), report.mobileLab.sha256);
assert.equal((candidate.match(/class="purchase"/g) ?? []).length, 1);
assert(candidate.includes(report.offer.affiliateUrl.replaceAll("&", "&amp;")));
assert(isProductAffiliateLink(report.offer.affiliateUrl, report.item.merchantUrl));
assert(!new URL(report.offer.affiliateUrl).searchParams.has("m"));
assert(!isProductAffiliateLink(report.offer.affiliateUrl, "https://item.rakuten.co.jp/kanidokoro/428/"));
assert.equal(new URL(report.image.suppliedUrl).searchParams.get("item_id"), report.item.rakutenInternalItemId);
assert(!report.image.displayed && !report.image.storedCopy);
assert.doesNotMatch(candidate, /<img\b|<iframe\b|<script\b|早割|送料無料|クーポン|最大10万|15,?200|14,?600|20,?000|1175|1,155|4\.09/u);
for (const promotion of ["earlyBird", "rakutenEarlyBird", "points", "coupon", "suppliedDisplayOnly"]) {
  assert(!report.promotions[promotion].displayed);
}
assert.equal(report.offer.desktopLive, "MATCH_CONFIRMED_BY_ADMIN_REPORT");
const admin = report.offer.adminPcEvidence;
assert.equal(admin.observedDateJst, "2026-12-09");
assert.equal(admin.observedAt, null);
assert.equal(admin.targetHash, report.artifacts.releaseCandidateSha256);
assert.equal(admin.finalListingNumber, report.item.listingNumber);
assert.equal(admin.smartphoneLanding, "UNKNOWN");
assert.equal(admin.currentCheckoutTotal, "UNKNOWN");
assert.equal(admin.codexOwnLiveVerification, "NOT_OBSERVED");
assert(admin.openedOfficialAffiliateLink && admin.productDetailsDisplayed && !admin.consumerFixedPrice);
assert.deepEqual(admin.priceOptions.specificDates.map(({ dateJst }) => dateJst),
  ["2026-12-29", "2026-12-30", "2026-12-31"]);
for (const option of admin.priceOptions.specificDates) {
  assert.equal(option.priceJpy - admin.priceOptions.noDateSelected.priceJpy, admin.priceOptions.spreadJpy);
  assert.equal(100 * admin.priceOptions.spreadJpy / option.priceJpy, admin.priceOptions.percentDifference.value);
}
assert.equal(admin.priceOptions.percentDifference.basis, "SPECIFIED_DATE_PRICE");
assert.equal(admin.shippingDisplay, "FREE");
assert.equal(report.promotions.rakutenEarlyBird.reportedEndDateJst, admin.retailEarlyBirdEndDateJst);
assert.match(candidate, /届け日を指定しない注文と、日付を選ぶ注文では価格条件が異なる/u);
assert.match(candidate, /銀行振込・コンビニ・郵便局/u);
assert.match(candidate, /カードの承認エラー時は注文が取り消されます/u);
assert.equal(report.offer.mobileLive, "UNKNOWN");
assert.equal(report.status, "HOLD");
assert(!report.approvedForPublication);
const quality = evaluateQuality({
  schemaVersion: 1,
  html: candidate,
  targetUrl: report.item.targetUrl,
  targetHash: report.artifacts.releaseCandidateSha256,
  asOf: report.asOf,
}, { verifiedEvidence: report.quality.evidence });
assert.deepEqual(quality, report.quality);
assert.equal(quality.threshold, 80);
assert.equal(quality.score, 85);
assert.equal(quality.dimensions.ctaFit.points, null);
assert.equal(quality.status, "UNKNOWN");
assert.deepEqual(quality.hardGates, {
  affiliateCompliance: "PASS", fakeExperience: "PASS", scaledContentRisk: "UNKNOWN", requiredEvidence: "PASS",
});
assert(report.mobileLab.rows.every((row) => row.horizontalOverflow === false &&
  row.touchAccordion === "PASS" && row.sponsoredTapDispatchedAndBlocked === "PASS"));
assert(report.creativeLayout.rows.filter((row) => row.creativeWidth === 240)
  .every((row) => row.fitsContainer && !row.overflow));
assert(report.creativeLayout.rows.filter((row) => row.creativeWidth === 504 && row.viewport < 500)
  .every((row) => row.overflow));

function readSite(root, prefix = "", result = new Map()) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = join(root, entry.name);
    if (entry.isDirectory()) readSite(file, prefix + entry.name + "/", result);
    else if (entry.isFile() && (entry.name.endsWith(".html") || prefix === "" && entry.name === "sitemap.xml")) {
      result.set(prefix + entry.name, readFileSync(file, "utf8"));
    }
  }
  return result;
}
const args = {
  targetUrl: report.item.targetUrl,
  merchantUrl: report.item.merchantUrl,
  siteFiles: readSite(fileURLToPath(new URL("../../../docs/", import.meta.url))),
};
assert(!checkProductPublication({ ...args, html: preview }).checks.indexAllowed);
assert.deepEqual(checkProductPublication({ ...args, html: candidate }), report.seo);
assert.equal(report.seo.status, "PASS");
console.log("Takumi static evidence checks passed; publication HOLD");
