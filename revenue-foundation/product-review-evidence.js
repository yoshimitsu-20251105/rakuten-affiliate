import { createHash } from "node:crypto";
import { evaluateQuality } from "./quality-gate.js";

const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const timed = (value) => nonempty(value) && /^\d{4}-\d\d-\d\dT.+(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));

function approvedFact(entry) {
  return record(entry) && nonempty(entry.id) && nonempty(entry.sourceRef) && timed(entry.observedAt) &&
    entry.evidenceType === "FACT" && entry.isSynthetic === false;
}

function bindObservation(entry, targetHash) {
  if (!approvedFact(entry) || !nonempty(entry.appliesTo) || !record(entry.observation) ||
      (entry.targetHash !== undefined && entry.targetHash !== targetHash)) return null;
  const { id, sourceRef, observedAt, evidenceType, isSynthetic, appliesTo, observation } = entry;
  return { id, sourceRef, observedAt, evidenceType, isSynthetic, appliesTo, observation, targetHash };
}

function productUrlKey(value) {
  if (!nonempty(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    return url.origin + decodeURIComponent(url.pathname).replace(/\/+$/, "");
  } catch {
    return null;
  }
}

function knownCriterion(value) {
  return (typeof value === "number" && Number.isFinite(value) && value >= 0) ||
    (nonempty(value) && !/^(?:unknown|n\/a|未確認|未取得|不明|対象外|[-—])$/iu.test(value.normalize("NFKC").trim()));
}

function bindComparison(comparison, itemCode, targetHash) {
  if (!approvedFact(comparison) || !nonempty(comparison.pageQuote) || !Array.isArray(comparison.products) ||
      !comparison.products.some((product) => product?.itemCode === itemCode) ||
      (comparison.targetHash !== undefined && comparison.targetHash !== targetHash)) return null;
  const keys = comparison.products.map((product) => productUrlKey(product?.itemUrl));
  if (keys.includes(null) || new Set(keys).size !== keys.length ||
      !comparison.products.every((product) => record(product.criteria))) return null;
  const [first, ...others] = comparison.products;
  const common = Object.entries(first.criteria).filter(([axis, value]) => nonempty(axis) && knownCriterion(value) &&
    others.every((product) => Object.hasOwn(product.criteria, axis) && knownCriterion(product.criteria[axis])));
  return bindObservation({
    ...comparison,
    appliesTo: "comparisonSpecificity",
    observation: { pageQuote: comparison.pageQuote, comparedProducts: keys.length, comparisonCriteria: common.length },
  }, targetHash);
}

/**
 * Score a generated product review using the existing Gate. trustedRegister must
 * be supplied separately by the operator, from an independent observation store.
 * Supplier responses and artifact input cannot provide that register. Binding
 * applies only to the exact SKU, destination URL and UTF-8 bytes reviewed.
 */
export function evaluateProductReview({ html, targetUrl, itemCode, asOf }, { trustedRegister = null } = {}) {
  if (!nonempty(html) || !nonempty(targetUrl) || !nonempty(itemCode) || !timed(asOf)) {
    throw new Error("INVALID_PRODUCT_REVIEW_INPUT");
  }
  const targetHash = createHash("sha256").update(html, "utf8").digest("hex");
  const input = { schemaVersion: 1, html, targetUrl, targetHash, asOf };
  const evidenceStatus = trustedRegister == null ? "MISSING" :
    trustedRegister.schemaVersion === 1 && trustedRegister.targetUrl === targetUrl &&
    trustedRegister.itemCode === itemCode && trustedRegister.targetHash === targetHash ? "MATCHED" : "SCOPE_MISMATCH";
  const verifiedEvidence = [];
  if (evidenceStatus === "MATCHED") {
    if (!Array.isArray(trustedRegister.observations)) throw new Error("INVALID_PRODUCT_REVIEW_REGISTER");
    for (const entry of trustedRegister.observations) {
      const bound = bindObservation(entry, targetHash);
      if (bound) verifiedEvidence.push(bound);
    }
    const comparison = bindComparison(trustedRegister.comparison, itemCode, targetHash);
    if (comparison) verifiedEvidence.push(comparison);
  }
  return { quality: evaluateQuality(input, { verifiedEvidence }), evidenceStatus };
}
