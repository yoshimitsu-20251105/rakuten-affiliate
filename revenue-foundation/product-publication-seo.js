import { SITE_URL } from "../lib/site-config.js";

const SITE = new URL(`${SITE_URL.replace(/\/$/, "")}/`);
const ITEM_HOST = "item.rakuten.co.jp";
const AFFILIATE_HOST = "hb.afl.rakuten.co.jp";
const TAG = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-z][\w:-]*)(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi;
const RAW_TEXT = new Set(["script", "style", "noscript", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "plaintext"]);
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const ROBOTS_BLOCK = /\b(?:noindex|nofollow|none|unavailable_after)\b/i;
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (match, ref) => {
    if (ref[0] !== "#") return ENTITIES[ref.toLowerCase()];
    const point = /^#x/i.test(ref) ? Number.parseInt(ref.slice(2), 16) : Number(ref.slice(1));
    return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : match;
  });
}

function attributes(markup, tagLength) {
  const result = Object.create(null);
  for (const [, key, double, single, bare] of markup.slice(tagLength, -1)
    .matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const name = key.toLowerCase();
    if (!Object.hasOwn(result, name)) result[name] = decode(double ?? single ?? bare ?? "");
  }
  return result;
}

function splitWords(value = "") {
  return value.toLowerCase().trim().split(/\s+/);
}

// Statically inspect markup generated for this site. Script, inert, and hidden text cannot supply links or ad disclosure.
function inspect(markup) {
  const stack = [];
  const metas = [];
  const links = [];
  const anchors = [];
  let previous = 0;
  let rawText = null;
  let displayed = "";
  let hasBase = false;
  for (const match of markup.matchAll(TAG)) {
    const [literal, closing, tagName] = match;
    const name = tagName?.toLowerCase();
    const parent = stack.at(-1);
    if (!rawText && parent?.area === "body" && !parent.hidden) displayed += markup.slice(previous, match.index);
    previous = match.index + literal.length;
    if (!name) continue;
    if (rawText) {
      if (closing && rawText === name && name !== "plaintext") rawText = null;
      continue;
    }
    if (closing) {
      const index = stack.findLastIndex((entry) => entry.name === name);
      if (index >= 0) stack.length = index;
      continue;
    }
    const a = attributes(literal, tagName.length + 1);
    const area = name === "head" || name === "body" ? name : parent?.area;
    const inert = Boolean(parent?.inert || name === "template");
    const hidden = Boolean(parent?.hidden || inert || Object.hasOwn(a, "hidden") ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\b/i.test(a.style ?? ""));
    if (!inert) {
      if (name === "meta") metas.push(a);
      if (name === "link") links.push({ a, directHead: parent?.name === "head" });
      if (name === "base") hasBase = true;
      if (name === "a" && a.href && area === "body") anchors.push({ a, hidden, preceding: displayed.length });
    }
    if (RAW_TEXT.has(name)) rawText = name;
    else if (!VOID_TAGS.has(name)) stack.push({ name, area, hidden, inert });
  }
  return { metas, links, anchors, hasBase, displayed };
}

function webUrl(value, base) {
  if (typeof value !== "string" || !value.trim()) return null;
  const url = URL.parse(value, base);
  return url && /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
}

function sameSite(url) {
  return url?.origin === SITE.origin && url.pathname.startsWith(SITE.pathname);
}

function sitePath(url) {
  if (!sameSite(url)) return null;
  try {
    const pathname = decodeURIComponent(url.pathname.slice(SITE.pathname.length));
    if (/[\\%\u0000-\u001f\u007f]/u.test(pathname) || pathname.split("/").some((part) => part === "." || part === "..")) return null;
    return !pathname || pathname.endsWith("/") ? `${pathname}index.html` : pathname;
  } catch {
    return null;
  }
}

function merchantPath(href) {
  const url = webUrl(href);
  return url?.protocol === "https:" && url.host === ITEM_HOST && !url.search && !url.hash && /^\/[\w-]+\/[\w.-]+\/?$/u.test(url.pathname)
    ? url.pathname.replace(/\/$/, "") : null;
}

/** Checks declared destinations only. Nothing resolves a redirect or verifies affiliate ownership. */
export function isProductAffiliateLink(affiliateUrl, merchantUrl) {
  const expected = merchantPath(merchantUrl);
  const affiliate = webUrl(affiliateUrl);
  if (!expected || affiliate?.protocol !== "https:" || affiliate.host !== AFFILIATE_HOST || affiliate.hash ||
      !/^\/(?:hgc|ichiba)\/[^/]+\/?$/.test(affiliate.pathname)) return false;
  const pc = affiliate.searchParams.getAll("pc");
  const mobile = affiliate.searchParams.getAll("m");
  return pc.length === 1 && merchantPath(pc[0]) === expected && mobile.length <= 1 &&
    mobile.every((destination) => merchantPath(destination) === expected);
}

function isPaid(anchor, target) {
  const host = webUrl(anchor.a.href, target)?.hostname ?? "";
  return splitWords(anchor.a.rel).includes("sponsored") || /(?:^|\.)(?:afl\.rakuten\.co\.jp|a\.r10\.to)$/i.test(host);
}

function disallowsIndex(metas) {
  return metas.some((meta) => {
    const name = meta.name?.trim().toLowerCase();
    return (name === "robots" || name === "googlebot") && ROBOTS_BLOCK.test(meta.content ?? "");
  });
}

function sitemapIncludesOnce(xml, target, path) {
  if (typeof xml !== "string") return false;
  const clean = xml.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const body = clean.match(/^\s*(?:<\?xml\b[^>]*\?>\s*)?<urlset\b[^>]*>([\s\S]*?)<\/urlset>\s*$/)?.[1];
  if (!body || /<!DOCTYPE|<!ENTITY/i.test(clean)) return false;
  let exact = 0;
  let aliases = 0;
  // Inspect repository's URL records rather than counting comments, image locs, or Sitemap index records.
  for (const [, urlEntry] of body.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const match = urlEntry.match(/^\s*<loc>([^<]+)<\/loc>(?:\s*<(lastmod|changefreq|priority)>[^<]*<\/\2>)*\s*$/);
    if (!match) return false;
    const href = decode(match[1].trim());
    if (href === target.href) exact++;
    if (sitePath(webUrl(href)) === path) aliases++;
  }
  if (/[^\s]/.test(body.replace(/<url>[\s\S]*?<\/url>/g, ""))) return false;
  return exact === 1 && aliases === 1;
}

/** Offline preflight for a proposed replacement. Does not fetch a remote page or grant approval. */
export function checkProductPublication({ html, targetUrl, merchantUrl, siteFiles } = {}) {
  const files = siteFiles instanceof Map ? siteFiles : new Map(Object.entries(siteFiles ?? {}));
  const target = webUrl(targetUrl);
  const path = sitePath(target);
  const scope = Boolean(path && /^(?:articles|guides)\/[\w-]+\.html$/u.test(path) && target?.href === new URL(path, SITE).href &&
    targetUrl === target.href && merchantPath(merchantUrl) && typeof html === "string" && html.trim());
  const document = inspect(scope ? html : "");
  const canonicals = document.links.filter(({ a }) => splitWords(a.rel).includes("canonical"));
  const paid = document.anchors.filter((anchor) => isPaid(anchor, target));
  const navigable = document.anchors.filter(({ a, hidden }) => !hidden && !a.href.trim().startsWith("#"));
  const internal = navigable.map(({ a }) => webUrl(a.href, target)).filter((url) => url?.origin === SITE.origin);
  const hasPage = (localPath) => Boolean(localPath && typeof files.get(localPath) === "string" && files.get(localPath).trim());
  const incoming = scope && [...files].some(([sourcePath, source]) => {
    if (typeof sourcePath !== "string" || !sourcePath.endsWith(".html") || sourcePath === path || typeof source !== "string") return false;
    const info = inspect(source);
    return !info.hasBase && !disallowsIndex(info.metas) && info.anchors.some(({ a, hidden }) =>
      !hidden && !splitWords(a.rel).includes("nofollow") && webUrl(a.href, new URL(sourcePath, SITE))?.href === target.href);
  });
  const discloseBefore = paid.length ? decode(document.displayed.slice(0, paid[0].preceding)).normalize("NFKC") : "";
  const checks = {
    scope,
    indexAllowed: scope && !document.hasBase && !disallowsIndex(document.metas) &&
      !document.metas.some((meta) => meta["http-equiv"]?.trim().toLowerCase() === "refresh"),
    selfCanonical: scope && canonicals.length === 1 && canonicals[0].directHead && canonicals[0].a.href === target.href,
    sitemapUnique: scope && sitemapIncludesOnce(files.get("sitemap.xml"), target, path),
    existingPage: scope && hasPage(path),
    inboundLink: incoming,
    internalLinks: scope && internal.some((url) => sitePath(url) !== path) && internal.every((url) => hasPage(sitePath(url))),
    sponsoredLinks: scope && paid.length > 0 && paid.every(({ a, hidden }) => !hidden && splitWords(a.rel).includes("sponsored") &&
      isProductAffiliateLink(a.href, merchantUrl)) && navigable.filter(({ a }) => splitWords(a.class).includes("purchase"))
      .every(({ a }) => isProductAffiliateLink(a.href, merchantUrl)),
    adDisclosure: scope && /(?:広告|\bPR\b)/iu.test(discloseBefore) &&
      /(?:アフィリエイト(?:広告|リンク|プログラム)|affiliate (?:links?|disclosure))/iu.test(discloseBefore) &&
      !/(?:リンク|広告)\s*(?:を|は|が)\s*(?:含みません|含まれません|使っていません)/u.test(discloseBefore),
  };
  return { status: Object.values(checks).every(Boolean) ? "PASS" : "HOLD", checks };
}
