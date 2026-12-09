import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { addGa4ToProductPage, renderGa4PageTags } from "../../lib/affiliate-measurement.js";
import { SITE_URL } from "../../lib/site-config.js";

const gaMeasurementId = "G-TEST12345";
const targetUrl = `${SITE_URL}/articles/sample-product.html`;
const affiliate = "https://hb.afl.rakuten.co.jp/ichiba/example/?pc=https%3A%2F%2Fitem.rakuten.co.jp%2Fstore%2F123456%2F&tracking-value=excluded";
const legacyAffiliate = affiliate.replace("/ichiba/", "/hgc/") + "&m=http%3A%2F%2Fm.rakuten.co.jp%2Fstore%2Fi%2F123456";
const options = { gaMeasurementId, targetUrl };

function inlineScripts(html) {
  return [...html.matchAll(/<script>([\s\S]*?)<\/script>/gu)].map(([, source]) => source);
}

function productPage(extraHead = "") {
  return `<!doctype html>
<html lang="ja">
<head>
<link rel="canonical" href="${targetUrl}">
${extraHead}
</head>
<body><main><a class="purchase" href="${affiliate.replaceAll("&", "&amp;")}" rel="sponsored">楽天市場へ</a></main></body>
</html>
`;
}

function client(sources) {
  const handlers = [];
  const document = { addEventListener(name, handler) {
    assert.equal(name, "click");
    handlers.push(handler);
  } };
  const window = { document, URL };
  window.window = window;
  for (const source of sources) runInNewContext(source, window);
  function click({ href = affiliate, cta = true, descendant = false, isTrusted = true, defaultPrevented = false } = {}) {
    const anchor = { getAttribute(name) {
      assert.equal(name, "href");
      return href;
    } };
    const target = { closest(selector) {
      assert.match(selector, /a\.purchase\[rel~="sponsored" i\]/u);
      assert.match(selector, /a\.buy-btn-sm\[rel~="sponsored" i\]/u);
      return cta ? anchor : null;
    } };
    const event = { isTrusted, defaultPrevented, target: descendant ? { nodeType: 3, parentElement: target } : target,
      preventDefault() { assert.fail("Measurement must not block CTA navigation"); } };
    for (const handler of handlers) handler(event);
  }
  return { window, handlers, click };
}

function events(window) {
  return JSON.parse(JSON.stringify((window.dataLayer ?? []).filter((call) => call[0] === "event").map((call) => Array.from(call))));
}

test("GA4: no configured ID keeps analytics absent; legacy bootstrap remains exact", () => {
  assert.equal(renderGa4PageTags(undefined, { affiliateClick: true }), "");
  assert.equal(renderGa4PageTags(""), "");
  assert.equal(renderGa4PageTags(gaMeasurementId), `<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST12345"></script>
<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-TEST12345');</script>`);
  assert.throws(() => renderGa4PageTags('G-SCRIPT"><script>bad</script>'), /INVALID_GA4_MEASUREMENT_ID/u);
});

test("GA4: sponsored product CTA emits one safe event per activation despite loader repetition", () => {
  const scripts = inlineScripts(renderGa4PageTags(gaMeasurementId, { affiliateClick: true }));
  const [bootstrap, tracking] = scripts;
  const browser = client([bootstrap, tracking, tracking]);
  assert.equal(browser.handlers.length, 1);
  browser.click({ descendant: true });
  browser.click({ href: legacyAffiliate });
  assert.deepEqual(events(browser.window), [
    ["event", "affiliate_click", { page_type: "affiliate_product" }],
    ["event", "affiliate_click", { page_type: "affiliate_product" }],
  ]);
  assert.doesNotMatch(JSON.stringify(events(browser.window)), /tracking-value|123456|hb\.afl|affiliateUrl|link_url/u);
});

test("GA4: ignored clicks and missing gtag leave normal navigation and queue alone", () => {
  const scripts = inlineScripts(renderGa4PageTags(gaMeasurementId, { affiliateClick: true }));
  const browser = client(scripts);
  for (const input of [
    { cta: false }, { isTrusted: false }, { defaultPrevented: true },
    { href: affiliate.replace("https://hb", "http://hb") },
    { href: affiliate.replace("hb.afl.rakuten.co.jp", "example.test") },
    { href: affiliate.replace("hb.afl.rakuten.co.jp", "user@hb.afl.rakuten.co.jp") },
    { href: affiliate.replace("/ichiba/", "/other/") },
    { href: affiliate.replace("item.rakuten.co.jp", "item.example.test") },
    { href: `${affiliate}&pc=https%3A%2F%2Fitem.rakuten.co.jp%2Fstore%2Fdifferent` },
    { href: affiliate.replace("/?pc=", "/?other=") },
  ]) browser.click(input);
  browser.window.gtag = undefined;
  assert.doesNotThrow(() => browser.click());
  assert.deepEqual(events(browser.window), []);
});

test("GA4: approved standalone retains body and strict CSP authorizes only required added code", () => {
  const html = productPage(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; base-uri 'none'">`);
  const result = addGa4ToProductPage(html, options);
  assert.equal(result.split("<body>")[1], html.split("<body>")[1]);
  const content = result.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)"/u)[1];
  assert.match(content, /default-src 'none'; img-src 'none'; style-src 'unsafe-inline'; base-uri 'none'/u);
  assert.match(content, /connect-src https:\/\/www\.google-analytics\.com https:\/\/region1\.google-analytics\.com/u);
  assert.doesNotMatch(content.match(/script-src[^;]*/u)[0], /unsafe-inline|https:\s|\*/u);
  const scripts = inlineScripts(result);
  assert.equal(scripts.length, 2);
  for (const script of scripts) {
    const digest = createHash("sha256").update(script).digest("base64");
    assert(content.includes(`'sha256-${digest}'`));
  }
  const browser = client(scripts);
  browser.click();
  assert.equal(events(browser.window).length, 1);
});

test("GA4: standalone rejects draft, blocked, unexpected or already instrumented artifacts", () => {
  for (const html of [
    productPage('<meta name="ROBOTS" content="NOINDEX,NOFOLLOW">'),
    productPage("<meta content='noindex' name='googlebot'>"),
    productPage('<meta http-equiv="refresh" content="1;url=https://example.test">'),
    productPage('<link rel="canonical" href="https://example.test/other">'),
    productPage().replace("/sample-product.html", "/other.html"),
    productPage().replace("<main>", "<main>公開前レビュー用"),
    addGa4ToProductPage(productPage(), options),
  ]) assert.throws(() => addGa4ToProductPage(html, options), /INCOMPATIBLE_PUBLICATION_GA4_HTML/u);
  assert.throws(() => addGa4ToProductPage(productPage(), { ...options, targetUrl: `${SITE_URL}/rankings/senior-cat-food.html` }),
    /INCOMPATIBLE_PUBLICATION_GA4_HTML/u);
  assert.throws(() => addGa4ToProductPage(productPage(), { ...options, gaMeasurementId: "" }),
    /INVALID_GA4_MEASUREMENT_ID/u);
});

test("GA4: guide release receives analytics while only the live CSP meta is modified", () => {
  const csp = `<meta data-content="untouched" http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`;
  const guide = `${SITE_URL}/guides/sample-product.html`;
  const html = productPage(`<!-- ${csp} -->\n${csp}`)
    .replace(targetUrl, guide).replace("<head>", '<head prefix="example: https://example.test/">');
  const result = addGa4ToProductPage(html, { ...options, targetUrl: guide });
  assert(result.includes(`<!-- ${csp} -->`));
  assert(result.includes('<head prefix="example: https://example.test/">'));
  assert(result.includes('data-content="untouched"'));
  assert.equal((result.match(/script-src /gu) ?? []).length, 1);
  assert(result.includes("img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"));
  const browser = client(inlineScripts(result));
  browser.click();
  assert.equal(events(browser.window).length, 1);
});

test("GA4: ambiguous metadata and weakening a preexisting CSP are refused", () => {
  for (const robots of [
    '<meta name="robots" name="og:title" content="noindex">',
    '<meta name="ro&#98;ots" content="noindex">',
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><meta http-equiv="Content-Security-Policy" content="default-src \'self\'">',
  ]) assert.throws(() => addGa4ToProductPage(productPage(robots), options), /INCOMPATIBLE_PUBLICATION_GA4_HTML/u);
  for (const policy of [
    `default-src 'none'; script-src-elem 'none'`,
    `default-src 'none'; script-src 'unsafe-inline'`,
    `default-src 'none'; sandbox`,
  ]) assert.throws(() =>
    addGa4ToProductPage(productPage(`<meta http-equiv="Content-Security-Policy" content="${policy}">`), options),
    /INCOMPATIBLE_PUBLICATION_GA4_CSP/u);
});
