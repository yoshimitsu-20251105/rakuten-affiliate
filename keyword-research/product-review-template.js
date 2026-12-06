import { SITE_URL } from "../lib/site-config.js";

const ITEM_HOST = "item.rakuten.co.jp";
const AFFILIATE_HOST = "hb.afl.rakuten.co.jp";
const CHECK_AT = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2}))?$/;
const jpDate = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "long" });
const jpDateTime = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", dateStyle: "long", timeStyle: "short", hourCycle: "h23" });
const jpy = new Intl.NumberFormat("ja-JP");
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function text(value, limit) {
  if (typeof value !== "string" || !value.trim() || value.length > limit || /[\u0000-\u001f\u007f]/u.test(value)) {
    throw new Error("INVALID_REVIEW_TEXT");
  }
  return esc(value.trim());
}

function url(value) {
  const parsed = URL.parse(value);
  if (parsed?.protocol !== "https:" || parsed.username || parsed.password || parsed.port) throw new Error("INVALID_REVIEW_URL");
  return parsed;
}

function time(value) {
  if (typeof value !== "string" || !CHECK_AT.test(value)) throw new Error("INVALID_REVIEW_DATE");
  const date = new Date(value);
  const originalDay = value.slice(0, 10);
  const utcDay = new Date(originalDay);
  if (!Number.isFinite(+date) || !Number.isFinite(+utcDay) || utcDay.toISOString().slice(0, 10) !== originalDay) {
    throw new Error("INVALID_REVIEW_DATE");
  }
  const label = value.length === 10 ? `${jpDate.format(date)}（時刻未記録）` : `${jpDateTime.format(date)} JST`;
  return `<time datetime="${esc(value)}">${label}</time>`;
}

function money(value) {
  if (value == null) return "未確認";
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("INVALID_REVIEW_PRICE");
  return `${jpy.format(value)}円`;
}

function itemPath(item) {
  if (item.hostname !== ITEM_HOST || !/^\/[\w-]+\/[\w.-]+\/?$/u.test(item.pathname)) throw new Error("INVALID_RAKUTEN_ITEM");
  return item.pathname.replace(/\/$/, "");
}

function offerCard(offer) {
  const listing = url(offer.itemUrl);
  const listingPath = itemPath(listing);
  if (listing.search || listing.hash) throw new Error("INVALID_RAKUTEN_ITEM");
  let purchase = listing;
  if (offer.affiliateUrl != null) {
    const affiliate = url(offer.affiliateUrl);
    const targets = affiliate.searchParams.getAll("pc");
    const mobileTargets = affiliate.searchParams.getAll("m");
    if (affiliate.hostname !== AFFILIATE_HOST || !/^\/(hgc|ichiba)\/[^/]+\/?$/.test(affiliate.pathname) ||
        targets.length !== 1 || itemPath(url(targets[0])) !== listingPath || mobileTargets.length > 1 ||
        (mobileTargets.length === 1 && itemPath(url(mobileTargets[0])) !== listingPath)) {
      throw new Error("AFFILIATE_ITEM_MISMATCH");
    }
    purchase = affiliate;
  }
  const price = money(offer.priceYen);
  const shipping = money(offer.shippingYen);
  const total = offer.priceYen == null || offer.shippingYen == null ? "未確認" : money(offer.priceYen + offer.shippingYen);
  if ((offer.shippingYen != null || offer.delivery != null) && !offer.region) throw new Error("DELIVERY_REGION_REQUIRED");
  const region = offer.region ? text(offer.region, 65) : "配送先で確認";
  const stock = { IN_STOCK: "在庫ありの表示", SOLD_OUT: "在庫なしの表示", UNKNOWN: "未確認" }[offer.stock ?? "UNKNOWN"];
  if (typeof stock !== "string") throw new Error("INVALID_REVIEW_STOCK");
  if ((offer.priceYen != null || offer.shippingYen != null || offer.delivery != null ||
      stock !== "未確認") && !offer.checkedAt) throw new Error("OFFER_OBSERVED_DATE_REQUIRED");
  const delivery = offer.delivery == null ? "未確認。注文画面で確認" : text(offer.delivery, 135);
  const purchaseLink = offer.stock === "SOLD_OUT" ? "" : `
    <a class="purchase" href="${esc(purchase.href)}" target="_blank" rel="${purchase === listing ? "" : "sponsored "}noopener noreferrer">楽天市場で在庫・納期を確認</a>`;
  return `<article class="offer">
    <h3>${text(offer.shop, 85)}</h3>
    <dl>
      <div><dt>商品価格</dt><dd>${price}</dd></div>
      <div><dt>送料</dt><dd>${shipping}</dd></div>
      <div><dt>送料込み</dt><dd><strong>${total}</strong></dd></div>
      <div><dt>配送先</dt><dd>${region}</dd></div>
      <div><dt>在庫</dt><dd>${stock}</dd></div>
      <div><dt>納期・条件</dt><dd>${delivery}</dd></div>
    </dl>${offer.checkedAt ? `<p class="stamp">店舗表示の確認 ${time(offer.checkedAt)}</p>` : ""}${purchaseLink}
  </article>`;
}

function link({ label, href }) {
  return `<a href="${esc(url(href).href)}" rel="noopener noreferrer">${text(label, 105)}</a>`;
}

function media(product) {
  if (!product.image) return "";
  const { src, alt, permission, width, height } = product.image;
  if (!Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) throw new Error("INVALID_IMAGE_SIZE");
  const proof = link(permission ?? {});
  return `<figure><img src="${esc(url(src).href)}" alt="${text(alt, 150)}" width="${width}" height="${height}" decoding="async" referrerpolicy="no-referrer"><figcaption>${proof}</figcaption></figure>`;
}

/** Render a single-product review draft. The caller supplies verified evidence and media permissions. */
export function renderProductReviewHtml(product) {
  const { title, name, summary, highlights, fit, offers, comparisons = [], notes = [], officialVideo, sources, related, checkedAt } = product;
  if (!Array.isArray(highlights) || highlights.length < 1 || highlights.length > 3 ||
      !Array.isArray(offers) || offers.length < 1 || offers.length > 3 || !Array.isArray(sources) || !sources.length) {
    throw new Error("INVALID_REVIEW_SECTIONS");
  }
  const titleText = text(title, 120);
  const intro = text(summary, 200);
  const cta = offers.map(offerCard).join("\n");
  const disclosure = offers.some((offer) => offer.affiliateUrl != null)
    ? "このページには楽天アフィリエイトリンクが含まれます。" : "公開版に楽天アフィリエイト広告を掲載予定です。";
  if (related && !url(related.href).href.startsWith(`${SITE_URL}/`)) throw new Error("INVALID_RELATED_PAGE");
  const list = (items, limit) => `<ul>${items.map((item) => `<li>${text(item, limit)}</li>`).join("")}</ul>`;

  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>${titleText}</title>
<meta name="description" content="${intro}">
<style>
  :root { color-scheme: light; font-family: system-ui, "Hiragino Sans", sans-serif; color: #1d201e; background: #f6f5f0; }
  * { box-sizing: border-box; }
  body { margin: 0; line-height: 1.65; overflow-wrap: anywhere; }
  main { max-width: 42rem; margin: auto; padding: 1.1rem 1rem 3rem; }
  h1 { font-size: clamp(1.45rem, 5vw, 2.15rem); line-height: 1.26; margin: .85rem 0 .55rem; }
  h2 { font-size: 1.2rem; line-height: 1.4; }
  h3 { font-size: 1rem; margin: 0 0 .6rem; }
  p, ul { margin-block: .6rem; }
  ul { padding-inline-start: 1.25rem; }
  section { margin-block-start: 1.7rem; }
  a { color: #185149; text-underline-offset: .18em; }
  a:focus-visible { outline: 3px solid #185149; outline-offset: 3px; }
  .draft, .stamp { color: #4c534e; font-size: .88rem; }
  .disclosure { font-size: .9rem; border-inline-start: .2rem solid #9c2820; padding-inline-start: .6rem; }
  .offer { background: #fff; border: 1px solid #dcded6; border-radius: .6rem; padding: .9rem; margin-block-end: .75rem; }
  dl { margin: 0; }
  dl div { display: grid; grid-template-columns: minmax(5.5rem, 1fr) minmax(0, 2fr); gap: .5rem; border-block-end: 1px solid #e7e8e1; padding: .36rem 0; }
  dt { color: #4c534e; }
  dd { margin: 0; }
  .purchase { display: flex; min-height: 48px; align-items: center; justify-content: center; padding: .65rem; margin-top: .75rem; border-radius: .4rem; background: #95251d; color: white; font-weight: 700; text-align: center; }
  figure { margin: .85rem 0; }
  img { display: block; max-width: 100%; max-height: 21rem; height: auto; object-fit: contain; }
  figcaption, footer { font-size: .86rem; }
  footer { margin-block-start: 1.8rem; }
</style>
</head>
<body>
<main>
<p class="draft">公開前レビュー用</p>
<p class="disclosure"><strong>広告・PR</strong> ${disclosure}</p>
<h1>${titleText}</h1>
<p><strong>${text(name, 110)}</strong></p>
${media(product)}
<p>${intro}</p>
${list(highlights, 140)}
<p><strong>向いている人</strong> ${text(fit, 200)}</p>
<section aria-labelledby="offer-title">
  <h2 id="offer-title">価格・送料・配送</h2>
  ${cta}
  <p class="stamp">注文画面で配送先を設定し、在庫、指定できる着日、送料・追加料金を含む支払総額を確認してください。</p>
</section>
${comparisons.length ? `<section><h2>比較</h2>${list(comparisons, 200)}</section>` : ""}
${notes.length ? `<section><h2>購入前の注意</h2>${list(notes, 200)}</section>` : ""}
${officialVideo ? `<p>${link(officialVideo)}</p>` : ""}
<footer>
  <p>情報確認 ${time(checkedAt)}</p>
  <p>出典 ${sources.map(link).join(" ／ ")}</p>
  ${related ? `<p>${link(related)}</p>` : ""}
</footer>
</main>
</body>
</html>
`;
}
