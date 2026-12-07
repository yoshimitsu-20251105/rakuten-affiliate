import { equal, deepEqual } from "node:assert/strict";
import { test } from "node:test";
import { SITE_URL } from "../../lib/site-config.js";
import { checkProductPublication, isProductAffiliateLink } from "../../revenue-foundation/product-publication-seo.js";

const targetUrl = `${SITE_URL}/articles/product_123.html`;
const other = `${SITE_URL}/rankings/まとめ.html`;
const merchantUrl = "https://item.rakuten.co.jp/shop/000123/";
const affiliate = (pc = merchantUrl, mobile = merchantUrl) =>
  `https://hb.afl.rakuten.co.jp/hgc/reviewer-placeholder/?pc=${encodeURIComponent(pc)}&amp;m=${encodeURIComponent(mobile)}`;
const source = (canon = targetUrl, meta = "", body = `<a href="${affiliate()}" rel="sponsored noopener noreferrer" class="purchase">楽天市場</a>`,
  disclosure = "<p>広告・PR このページには楽天アフィリエイトリンクが含まれます。</p>") =>
  `<!DOCTYPE html><html lang="ja"><head><link rel="canonical" href="${canon}">${meta}</head>` +
  `<body><main><h1>確認用の商品</h1>${disclosure}${body}<a href="../rankings/まとめ.html#specs">比較</a></main></body></html>`;
const sitemap = (urls) => `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">` +
  urls.map((url) => `<url><loc>${url}</loc><lastmod>2026-12-07</lastmod></url>`).join("") + "</urlset>";
const fixture = () => new Map([
  ["index.html", `<html><head></head><body><a href="articles/product_123.html">商品</a></body></html>`],
  ["articles/product_123.html", "<html><body><main>既存の商品</main></body></html>"],
  ["rankings/まとめ.html", "<html><body><main id=specs>比較</main></body></html>"],
  ["sitemap.xml", sitemap([targetUrl, other])],
]);
const inspect = (html = source(), siteFiles = fixture(), target = targetUrl) =>
  checkProductPublication({ html, targetUrl: target, merchantUrl, siteFiles });

test("published handoff passes for an existing page with scoped canonical, sitemap, internal navigation and declared paid destinations", () => {
  const siteFiles = fixture();
  const before = [...siteFiles];
  equal(inspect(source(), siteFiles).status, "PASS");
  equal(inspect(source(), Object.fromEntries(siteFiles)).status, "PASS");
  deepEqual([...siteFiles], before);
});

test("draft indexing directives (case insensitive), robots none, bot nofollow, refresh, and a fake base all hold", () => {
  for (const meta of [
    "<meta name=ROBOTS content='noindex,nofollow'>",
    "<meta name=\" robots \" content='none'>",
    "<meta name='GOOGLEBOT' content='index,nofollow'>",
    "<meta http-equiv='REFRESH' content='5;url=https://example.test/'>",
    "<base href='https://example.test/'>",
  ]) equal(inspect(source(targetUrl, meta)).checks.indexAllowed, false, meta);
  equal(inspect(source(undefined, "<meta name=robots content='index,follow'>")).checks.indexAllowed, true);
});

test("canonical is unique, exact, and a direct child of head", () => {
  for (const canonical of [other, `${targetUrl}?x=1`, `${targetUrl}#quote`, "product_123.html", "http://example.test/"])
    equal(inspect(source(canonical)).checks.selfCanonical, false, canonical);
  equal(inspect(source(targetUrl, `<link rel=canonical href="${targetUrl}">`)).checks.selfCanonical, false);
  equal(inspect(source().replace(`<head><link rel="canonical" href="${targetUrl}"></head><body>`,
    `<head></head><body><link rel="canonical" href="${targetUrl}">`)).checks.selfCanonical, false);
  equal(inspect(source().replace(`<link rel="canonical" href="${targetUrl}">`,
    `<template><link rel="canonical" href="${targetUrl}"></template>`)).checks.selfCanonical, false);
});

test("sitemap requires the canonical URL once; duplicate and encoded or parameter aliases are detected", () => {
  for (const urls of [[other], [targetUrl, targetUrl], [targetUrl, `${targetUrl}?tracking=1`],
    [targetUrl, targetUrl.replace("product", "%70roduct")]]) {
    const files = fixture();
    files.set("sitemap.xml", sitemap(urls));
    equal(inspect(source(), files).checks.sitemapUnique, false);
  }
  const files = fixture();
  files.set("sitemap.xml", sitemap([targetUrl]).replace("</loc>", `</loc><loc>${targetUrl}</loc>`));
  equal(inspect(source(), files).checks.sitemapUnique, false);
  files.set("sitemap.xml", sitemap([other]).replace("<url>", `<!-- <loc>${targetUrl}</loc> --><url>`));
  equal(inspect(source(), files).checks.sitemapUnique, false);
});

test("requires an existing article, a navigable incoming link, and resolvable internal page links", () => {
  equal(inspect(source().replace("../rankings/まとめ.html", "../rankings/missing.html")).checks.internalLinks, false);
  equal(inspect(source().replace("../rankings/まとめ.html", "../../other-project/page.html")).checks.internalLinks, false);
  equal(inspect(source().replace("../rankings/まとめ.html", "#specs")).checks.internalLinks, false);
  const files = fixture();
  files.delete("articles/product_123.html");
  equal(inspect(source(), files).checks.existingPage, false);
  files.set("index.html", `<html><body><span hidden><a href="${targetUrl}">影</a></span>` +
    `<script>const fake='<a href="${targetUrl}">偽</a>';</script><a rel=nofollow href="${targetUrl}">no</a></body></html>`);
  equal(inspect(source(), files).checks.inboundLink, false);
  equal(inspect(source(), files, "https://example.test/articles/product_123.html").checks.scope, false);
});

test("a guide can be proposed, but requires an existing file and reviewed inbound link and sitemap entry", () => {
  const guide = `${SITE_URL}/guides/part_456.html`;
  const siteFiles = fixture();
  const html = source(guide);
  const pending = inspect(html, siteFiles, guide);
  equal(pending.checks.scope, true);
  equal(pending.checks.existingPage, false);
  equal(pending.status, "HOLD");
  siteFiles.set("guides/part_456.html", html);
  siteFiles.set("index.html", `<html><body><a href="${guide}">交換ガイド</a></body></html>`);
  siteFiles.set("sitemap.xml", sitemap([guide, other]));
  equal(inspect(html, siteFiles, guide).status, "PASS");
});

test("paid link requires HTTPS, approved SKU scope, sponsored and advertising visible before the CTA", () => {
  const wrong = "https://item.rakuten.co.jp/shop/wrong/";
  for (const href of [affiliate(wrong), affiliate(merchantUrl, wrong), affiliate(merchantUrl, "http://m.rakuten.co.jp/shop/i/000123/"),
    affiliate().replace("https://", "http://"), affiliate().replace("hb.afl.rakuten.co.jp", "hb.afl.rakuten.co.jp.example.test"),
    "https://a.r10.to/opaque"]) {
    equal(inspect(source(undefined, "", `<a rel=sponsored href="${href}">楽天市場</a>`)).checks.sponsoredLinks, false);
  }
  equal(inspect(source().replace("sponsored noopener noreferrer", "noopener noreferrer")).checks.sponsoredLinks, false);
  equal(inspect(source().replace("class=\"purchase\"", "class=\"purchase\" hidden")).checks.sponsoredLinks, false);
  equal(inspect(source().replace("<p>広告", "<p style='display:none'>広告")).checks.adDisclosure, false);
  equal(inspect(source().replace("<p>広告", "<template><p>広告").replace("</p>", "</p></template>")).checks.adDisclosure, false);
  equal(inspect(source().replace("<p>広告・PR このページには楽天アフィリエイトリンクが含まれます。</p>", "")
    .replace("</a>", "</a><p>広告・PR アフィリエイトリンク</p>")).checks.adDisclosure, false);
  equal(inspect(source().replace("</main>", `<a class=purchase href="${merchantUrl}">無広告の購入リンク</a></main>`)).checks.sponsoredLinks, false);
  equal(isProductAffiliateLink(affiliate().replace("&amp;", "&"), merchantUrl), true);
  equal(isProductAffiliateLink(`${affiliate().replace("&amp;", "&")}&pc=${encodeURIComponent(merchantUrl)}`, merchantUrl), false);
});
