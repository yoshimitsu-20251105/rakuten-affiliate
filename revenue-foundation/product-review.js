import { SITE_URL } from "../lib/site-config.js";
import { addGa4ToProductPage } from "../lib/affiliate-measurement.js";
import { renderProductReviewHtml } from "../keyword-research/product-review-template.js";
import { checkProductPublication, isProductAffiliateLink } from "./product-publication-seo.js";
import { evaluateProductReview } from "./product-review-evidence.js";
import { hasFixedPriceClaim, resolveProductReviewPrice } from "./product-review-pricing.js";

const REVIEW_META = '<meta name="robots" content="noindex,nofollow">';
const REVIEW_BANNER = '<p class="draft">公開前レビュー用</p>';
const ARTICLE = /^(?:articles|guides)\/[a-zA-Z0-9_-]+\.html$/;
const RAKUTEN_CODE = /^[a-zA-Z0-9_-]+:[a-zA-Z0-9_.-]+$/;
const SOON = /(?:今だけ|本日限り|本日まで|期間限定|早割|クーポン)(?:の|で|価格|適用|が|を|中|終了|実施|\s|[!！])/u;
const OFFER_CARD = /<article class="offer">([\s\S]*?)<\/article>/;

function articlePath(target) {
  const path = typeof target === "string" && target.startsWith(`${SITE_URL}/`) ? target.slice(SITE_URL.length + 1) : "";
  if (!ARTICLE.test(path)) throw new Error("INVALID_PRODUCT_ARTICLE");
  return path;
}

function rakutenProduct(value) {
  const url = URL.parse(value);
  if (url?.origin !== "https://item.rakuten.co.jp" || url.username || url.password || url.search || url.hash ||
      !/^\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+\/?$/.test(url.pathname)) throw new Error("INVALID_PRODUCT_MERCHANT");
  return url.href.replace(/\/$/, "");
}

function publicationArtifact(reviewHtml, targetUrl) {
  if (reviewHtml.split(REVIEW_META).length !== 2 || reviewHtml.split(REVIEW_BANNER).length !== 2) {
    throw new Error("UNEXPECTED_PRODUCT_TEMPLATE");
  }
  return reviewHtml.replace(REVIEW_META, `<link rel="canonical" href="${targetUrl}">`).replace(REVIEW_BANNER, "");
}

function renderSingleProduct(editorial, offer) {
  const rendered = renderProductReviewHtml({ ...editorial, offers: [offer] });
  if (!OFFER_CARD.test(rendered)) throw new Error("UNEXPECTED_PRODUCT_TEMPLATE");
  // The offer is a section of this article. Keep one article boundary so the
  // existing Quality Gate reads the actual comparison below the offer card.
  return rendered.replace(OFFER_CARD, '<section class="offer">$1</section>');
}

function buyerCopy({ title, name, summary, highlights, fit, comparisons, notes, image, sources, related, officialVideo }) {
  return [title, name, summary, ...highlights, fit, ...(comparisons ?? []), ...(notes ?? []),
    image?.alt, image?.permission?.label, related?.label, officialVideo?.label, ...sources.map(({ label }) => label)]
    .filter(Boolean);
}

function socialDraft({ name, summary, officialVideo }, targetUrl) {
  return `公開前レビュー用・投稿未承認\n\n【広告・PR】\n${name}\n${summary}\n在庫・価格・送料・配送日は販売店の注文画面で確認してください。\n${targetUrl}\n${
    officialVideo ? `\n公式動画（配信元へのリンク）\n${officialVideo.href}\n` : ""
  }`;
}

export function prepareProductReview({ brief, asOf, siteFiles, collection, trustedRegister, gaMeasurementId }) {
  if (brief?.schemaVersion !== 1 || typeof brief.itemCode !== "string" || !RAKUTEN_CODE.test(brief.itemCode) ||
      !brief.editorial || Array.isArray(brief.editorial) || typeof brief.editorial !== "object") {
    throw new Error("INVALID_PRODUCT_REVIEW_BRIEF");
  }
  const { itemCode, merchantUrl, targetUrl, shop, editorial } = brief;
  const path = articlePath(targetUrl);
  const merchant = rakutenProduct(merchantUrl);
  if (merchant.split("/")[3].toLowerCase() !== itemCode.split(":")[0].toLowerCase()) {
    throw new Error("PRODUCT_SHOP_MISMATCH");
  }
  if ([shop, ...buyerCopy(editorial)].some((copy) => hasFixedPriceClaim(copy) || SOON.test(copy))) {
    throw new Error("STATIC_PRICE_OR_PROMO_CLAIM");
  }
  const matchingApi = collection?.status === "CONFIRMED" && collection.isSynthetic !== true && collection.itemCode === itemCode &&
    typeof collection.itemUrl === "string" && collection.itemUrl.replace(/\/$/, "") === merchant;
  const apiAffiliate = matchingApi ? collection.affiliateUrl : null;
  const proposedAffiliate = brief.affiliateUrl ?? apiAffiliate;
  const affiliateUrl = typeof proposedAffiliate === "string" && isProductAffiliateLink(proposedAffiliate, merchantUrl)
    ? proposedAffiliate : null;
  const price = resolveProductReviewPrice({ asOf, manual: brief.price, collection, itemCode, merchantUrl });
  const unchangedOffer = { shop, itemUrl: merchantUrl, quantity: brief.quantity, affiliateUrl };
  const previewOffer = { ...unchangedOffer, itemPrice: price.itemPrice, checkedAt: price.observedAt };
  const preview = renderSingleProduct(editorial, previewOffer);
  const publicationHtml = publicationArtifact(renderSingleProduct(editorial, unchangedOffer), targetUrl);
  const candidate = affiliateUrl && gaMeasurementId
    ? addGa4ToProductPage(publicationHtml, { gaMeasurementId, targetUrl }) : publicationHtml;
  const { quality, evidenceStatus } = evaluateProductReview({ html: candidate, targetUrl, itemCode, asOf }, { trustedRegister });
  const seo = checkProductPublication({ html: candidate, targetUrl, merchantUrl, siteFiles });
  const blockers = [
    !affiliateUrl && "OFFICIAL_LINK_UNVERIFIED",
    matchingApi && collection.availability === "UNAVAILABLE" && "CATALOG_UNAVAILABLE",
    quality.dimensions.ctaFit.points !== 5 && "AFFILIATE_DESTINATION_EVIDENCE_MISSING",
    quality.status !== "PASS" && "QUALITY_GATE_INCOMPLETE",
    seo.status !== "PASS" && "PUBLICATION_SEO_INCOMPLETE",
  ].filter(Boolean);
  return {
    preview,
    // Candidate bytes are supplied as text for evidence binding. This function never publishes.
    candidate,
    social: socialDraft(editorial, targetUrl),
    report: {
      targetUrl, path, itemCode, asOf, status: blockers.length ? "HOLD" : "READY_FOR_APPROVAL", blockers,
      price, evidenceStatus, quality, seo,
      catalogStatus: matchingApi ? "OBSERVED" : "UNKNOWN",
      catalogReason: matchingApi ? null : collection?.reasonCode ?? (collection ? "UNVERIFIED_ITEM" : "NOT_REQUESTED"),
      // The normalized provider result is written to the private report, not stdout.
      catalog: matchingApi ? collection : null,
      affiliateLink: affiliateUrl ? "DESTINATION_MATCHES" : "UNKNOWN",
      sourceRefs: editorial.sources.map(({ href }) => href),
    },
  };
}
