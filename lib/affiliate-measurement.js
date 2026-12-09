import { createHash } from "node:crypto";
import { SITE_URL } from "./site-config.js";

const GOOGLE_TAG = "https://www.googletagmanager.com";
const GOOGLE_COLLECT = ["https://www.google-analytics.com", "https://region1.google-analytics.com"];
const APPROVED_CTA = 'a.purchase[rel~="sponsored" i], a.buy-btn[rel~="sponsored" i], a.buy-btn-sm[rel~="sponsored" i]';
const AFFILIATE_HOST = "hb.afl.rakuten.co.jp";
const RETAIL_HOST = "item.rakuten.co.jp";
const OUTER_PATH = /^\/(?:ichiba|hgc)\/[^/]+\/?$/u;
const RETAIL_PATH = /^\/[\w-]+\/[\w.-]+\/?$/u;
const HEAD = /(<head\b[^<>]*>)([\s\S]*?)(<\/head\s*>)/giu;
const TAGS = /<!--[\s\S]*?-->|<(meta|link)\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/giu;
const ATTRIBUTES = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/gu;

const CLICK_SCRIPT = `(function () {
  if (window.__siteAffiliateClickBoundByPageRenderer) return;
  window.__siteAffiliateClickBoundByPageRenderer = true;
  document.addEventListener('click', function (event) {
    if (!event.isTrusted || event.defaultPrevented || typeof window.gtag !== 'function') return;
    const element = event.target?.nodeType === 3 ? event.target.parentElement : event.target;
    const cta = element?.closest?.(${JSON.stringify(APPROVED_CTA)});
    if (!cta) return;
    let link;
    let destination;
    try {
      link = new URL(cta.getAttribute('href'));
      const candidates = link.searchParams.getAll('pc');
      if (candidates.length !== 1) return;
      destination = new URL(candidates[0]);
    } catch (_) { return; }
    if (link.protocol !== 'https:' || link.host !== ${JSON.stringify(AFFILIATE_HOST)} ||
        link.username || link.password || link.hash || !${OUTER_PATH}.test(link.pathname) ||
        destination.protocol !== 'https:' || destination.host !== ${JSON.stringify(RETAIL_HOST)} ||
        destination.username || destination.password || destination.search || destination.hash ||
        !${RETAIL_PATH}.test(destination.pathname)) return;
    window.gtag('event', 'affiliate_click', { page_type: 'affiliate_product' });
  });
})();`;

function getScripts(gaMeasurementId, affiliateClick) {
  if (typeof gaMeasurementId !== "string" || !/^G-[A-Z0-9]{2,28}$/u.test(gaMeasurementId)) {
    throw new Error("INVALID_GA4_MEASUREMENT_ID");
  }
  const bootstrap = `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${gaMeasurementId}');`;
  return affiliateClick ? [bootstrap, CLICK_SCRIPT] : [bootstrap];
}

function renderTags(gaMeasurementId, scripts) {
  return [`<script async src="${GOOGLE_TAG}/gtag/js?id=${gaMeasurementId}"></script>`,
    ...scripts.map((script) => `<script>${script}</script>`)].join("\n");
}

/** Use on normal generated page shells. Leave the original renderer in place on protected pages. */
export function renderGa4PageTags(gaMeasurementId, { affiliateClick = false } = {}) {
  if (gaMeasurementId == null || gaMeasurementId === "") return "";
  return renderTags(gaMeasurementId, getScripts(gaMeasurementId, affiliateClick));
}

function readAttributes(markup, name) {
  const offset = name.length + 1;
  const values = Object.create(null);
  let policyContent;
  for (const attr of markup.slice(offset, -1).matchAll(ATTRIBUTES)) {
    const [token, rawName, double, single, bare] = attr;
    const key = rawName.toLowerCase();
    if (Object.hasOwn(values, key)) throw new Error("INCOMPATIBLE_PUBLICATION_GA4_HTML");
    values[key] = double ?? single ?? bare ?? "";
    if (key === "content") policyContent = { start: offset + attr.index, end: offset + attr.index + token.length };
  }
  return { values, policyContent };
}

function preparePolicy(source, scripts) {
  const policy = new Map();
  for (const rule of source.split(";")) {
    const [name, ...values] = rule.trim().split(/\s+/u);
    if (!name) continue;
    if (!/^[a-z][a-z0-9-]*$/iu.test(name) || policy.has(name.toLowerCase()) ||
        values.some((value) => /[&"<>`]/u.test(value))) throw new Error("INVALID_PUBLICATION_GA4_CSP");
    policy.set(name.toLowerCase(), values);
  }
  if (!policy.size || policy.has("sandbox") || policy.has("script-src-elem")) {
    throw new Error("INCOMPATIBLE_PUBLICATION_GA4_CSP");
  }
  const current = (name) => policy.get(name) ?? policy.get("default-src") ?? [];
  if (current("script-src").includes("'unsafe-inline'")) throw new Error("INCOMPATIBLE_PUBLICATION_GA4_CSP");
  function append(name, allowed) {
    policy.set(name, [...new Set([...current(name).filter((value) => value !== "'none'"), ...allowed])]);
  }
  append("script-src", [GOOGLE_TAG,
    ...scripts.map((script) => `'sha256-${createHash("sha256").update(script).digest("base64")}'`)]);
  append("connect-src", GOOGLE_COLLECT);
  return [...policy].map(([name, values]) => [name, ...values].join(" ")).join("; ");
}

/**
 * Decorate an approved standalone product artifact while keeping its editorial bytes.
 * The caller supplies the allowlisted article URL and separately verifies its CTA.
 * Invoke after removing the review-only markers and before hashing the release artifact.
 */
export function addGa4ToProductPage(html, { gaMeasurementId, targetUrl }) {
  const base = `${SITE_URL}/`;
  if (typeof html !== "string" || typeof targetUrl !== "string" ||
      !targetUrl.startsWith(base) || !/^(?:articles|guides)\/[\w-]+\.html$/u.test(targetUrl.slice(base.length)) ||
      html.includes("公開前レビュー用") || /googletagmanager\.com|google-analytics\.com|\bgtag\s*\(/iu.test(html)) {
    throw new Error("INCOMPATIBLE_PUBLICATION_GA4_HTML");
  }
  const head = [...html.matchAll(HEAD)];
  if (head.length !== 1) throw new Error("INCOMPATIBLE_PUBLICATION_GA4_HTML");
  const [headMarkup, opening, content, closing] = head[0];
  const tags = [...content.matchAll(TAGS)].flatMap((match) => {
    const [markup, tagName] = match;
    if (!tagName) return [];
    const name = tagName.toLowerCase();
    const { values: attrs, policyContent } = readAttributes(markup, name);
    if ([attrs.rel, attrs.name, attrs["http-equiv"]].some((value) => value?.includes("&"))) {
      throw new Error("INCOMPATIBLE_PUBLICATION_GA4_HTML");
    }
    return [{ markup, name, attrs, policyContent, start: match.index }];
  });
  const canonicals = tags.filter(({ name, attrs }) =>
    name === "link" && attrs.rel?.toLowerCase().split(/\s+/u).includes("canonical"));
  const unsafeMeta = tags.some(({ name, attrs }) => name === "meta" &&
    (attrs["http-equiv"]?.toLowerCase() === "refresh" ||
      ["robots", "googlebot"].includes(attrs.name?.toLowerCase()) &&
      !/^(?:index|follow)(?:[\s,]+(?:index|follow))*$/iu.test(attrs.content?.trim() ?? "")));
  const policies = tags.filter(({ attrs, name }) =>
    name === "meta" && attrs["http-equiv"]?.toLowerCase() === "content-security-policy");
  if (canonicals.length !== 1 || canonicals[0].attrs.href !== targetUrl || unsafeMeta || policies.length > 1) {
    throw new Error("INCOMPATIBLE_PUBLICATION_GA4_HTML");
  }
  const scripts = getScripts(gaMeasurementId, true);
  let newContent = content;
  if (policies.length) {
    const [policy] = policies;
    if (!policy.policyContent) throw new Error("INCOMPATIBLE_PUBLICATION_GA4_CSP");
    const { start, end } = policy.policyContent;
    newContent = content.slice(0, policy.start + start) +
      `content="${preparePolicy(policy.attrs.content, scripts)}"` + content.slice(policy.start + end);
  }
  const resultHead = `${opening}${newContent}${renderTags(gaMeasurementId, scripts)}\n${closing}`;
  return html.slice(0, head[0].index) + resultHead + html.slice(head[0].index + headMarkup.length);
}
