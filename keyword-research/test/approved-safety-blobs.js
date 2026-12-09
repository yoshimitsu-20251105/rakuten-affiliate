import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const approvedSafetyBlobs = new Map([
  ["daily-audit/policy.js", "1a4eae12cc2548b8bec73b515b1f721953ca25be"],
  ["keyword-research/test/revenue-protection-helpers.js", "4ce9d8ffcaa1cd9ad9f0603c4b164773ed5e7cb4"],
  // Publication foundation: exact reviewed code, lock and fixture setup bytes.
  ["generate-site.js", "3f7072c2c96964998384e103508b452293bc97c0"],
  ["run-pipeline.ps1", "3c140ea4feddaa973f223a17226555d40111ab8b"],
  ["lib/affiliate-measurement.js", "db9ead92ea9b9175d1118091c69f3319286ad088"],
  ["lib/publication-protection.js", "1532b014e4604741a6490e84ee2b8e1ac437ee22"],
  ["publication-protection.json", "959bccdf65411c511ba41279a0878f31b56570a9"],
  ["revenue-foundation/product-review.js", "421af1b3fc9ff7d2ff7921b1d17caed4244757c7"],
  ["keyword-research/test/product-review-pipeline.test.js", "2f7fd246b68b0ac5d608e4af8fc46fda9010c7d8"],
  ["revenue-foundation/product-review-cli.js", "bed3ae793ca8e8a1e7b33a0de880f80eecb196ba"],
  ["keyword-research/test/generate-site-search-trial.test.js", "957ad5785df9e6082c42359fe2cfc3af8c4fa524"],
  ["keyword-research/test/product-data-freshness.test.js", "eccb7199fe186e3aa1cb414018dbf408ddfde118"],
  ["keyword-research/test/select-products-freeze.test.js", "66583ee91e379498f6d66f1f7d0bcc678128d708"],
  ["keyword-research/test/sitemap-lastmod.test.js", "1631d41cc3eaa2e6b246effda15c5ac4714cad35"],
]);

export function assertApprovedSafetyBlobs(repo) {
  for (const [path, expected] of approvedSafetyBlobs) {
    const bytes = readFileSync(join(repo, path));
    const actual = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    assert.equal(actual, expected, `Unapproved safety blob: ${path}`);
  }
}
