import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { contentHash, parseSitemapPaths } from "../../lib/sitemap-lastmod.js";

const PROJECT = fileURLToPath(new URL("../../", import.meta.url));
const SITE = "https://yoshimitsu-20251105.github.io/rakuten-affiliate";
const LOCK_FILE = "publication-protection.json";
const EXPERIMENT_RANKING = "rankings/petfood-sougou.html";
const EXPERIMENT_PAGE = "rankings/senior-cat-food.html";
const PRODUCT_CODES = ["kanidokoro:10000048", "kouragumi:10000367"];
const PRODUCT_PAGES = PRODUCT_CODES.map((code) => `articles/${code.replace(":", "_")}.html`);
const SITE_OUTPUTS = ["articles-data.json", "sitemap-lastmod.json"];
const MEASUREMENT_ID = "G-FIXTURE123";
const CATALOG_KEYWORD = "グレインフリー 国産 ドッグフード";

const FIXED_DATE = `const NativeDate = Date;
const instant = NativeDate.parse("2026-12-10T12:00:00Z");
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [instant])); }
  static now() { return instant; }
};
`;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function jsonAt(root, file) {
  return readFile(join(root, file), "utf-8").then(JSON.parse);
}

function writeJson(root, file, data) {
  return writeFile(join(root, file), JSON.stringify(data, null, 2) + "\n");
}

function readDoc(root, path) {
  return readFile(join(root, "docs", path));
}

function runGenerator(root) {
  return spawnSync(process.execPath, ["--import", "./fixed-date.mjs", "generate-site.js"], {
    cwd: root,
    encoding: "utf-8",
    env: {
      ...process.env,
      NODE_OPTIONS: "",
      GA_MEASUREMENT_ID: MEASUREMENT_ID,
    },
  });
}

function assertSuccess(result) {
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
}

function findCard(home, page) {
  const opening = `<a class="card" href="${page}">`;
  const begin = home.indexOf(opening);
  assert.notEqual(begin, -1, `card missing: ${page}`);
  assert.equal(home.indexOf(opening, begin + opening.length), -1, `duplicate card: ${page}`);
  const end = home.indexOf("</a>", begin + opening.length);
  assert.notEqual(end, -1);
  return home.slice(begin, end + "</a>".length);
}

function approvedArticle(path, index) {
  const seller = encodeURIComponent(`https://item.rakuten.co.jp/fixture-shop/approved-${index}/`);
  const affiliate = `https://hb.afl.rakuten.co.jp/ichiba/fixture-${index}/?pc=${seller}`;
  return `<!doctype html><html lang="ja"><head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="canonical" href="${SITE}/${path}">
<script>window.gtag?.("config", "${MEASUREMENT_ID}");</script>
</head><body><main>
<h1>審査済み商品 ${index}</h1>
<p>編集者による比較と、販売元が示す配送条件に基づく購入の注意点。</p>
<a class="purchase" href="${affiliate}" rel="sponsored noopener">楽天市場で確認</a>
<a href="../${EXPERIMENT_RANKING}">関連記事</a>
</main></body></html>\n`;
}

async function fixture(t) {
  // A space also exercises Windows and file URL handling in the actual generator.
  const root = await mkdtemp(join(tmpdir(), "publication protection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(join(PROJECT, "generate-site.js"), join(root, "generate-site.js"));
  await cp(join(PROJECT, "lib"), join(root, "lib"), { recursive: true });
  await mkdir(join(root, "docs", "rankings"), { recursive: true });
  await mkdir(join(root, "keyword-research"));
  await writeFile(join(root, "fixed-date.mjs"), FIXED_DATE);
  const searchTrial = await jsonAt(PROJECT, "keyword-research/search-trial-pages.json");
  searchTrial.pages = searchTrial.pages.filter((page) => page.path === EXPERIMENT_PAGE);
  assert.equal(searchTrial.pages.length, 1);
  await writeJson(root, "keyword-research/search-trial-pages.json", searchTrial);
  for (const path of [EXPERIMENT_PAGE, EXPERIMENT_RANKING]) {
    await cp(join(PROJECT, "docs", path), join(root, "docs", path));
  }
  const catalog = [...PRODUCT_CODES, "ordinary:item"].map((itemCode, index) => ({
    itemCode,
    itemName: `カタログの商品名 ${index}`,
    itemPrice: 9990 + index,
    itemUrl: `https://item.rakuten.co.jp/fixture-shop/catalog-${index}/`,
    catchcopy: "",
    reviewAverage: 4.8,
    reviewCount: 100 + index,
    matchedKeyword: CATALOG_KEYWORD,
  }));
  await writeJson(root, "articles-data.json", catalog);
  await writeJson(root, "selected-products.json", []);
  await writeJson(root, LOCK_FILE, { schemaVersion: 1, pages: [], cards: [] });
  assertSuccess(runGenerator(root));

  // Install the approved page bytes and cards over the output of the old catalog.
  // These are fixture files only; the shipped manifest must not approve a candidate.
  await cp(join(PROJECT, "docs", EXPERIMENT_RANKING), join(root, "docs", EXPERIMENT_RANKING));
  let home = (await readDoc(root, "index.html")).toString("utf-8");
  const cards = [];
  for (const [index, path] of PRODUCT_PAGES.entries()) {
    const page = approvedArticle(path, index);
    await writeFile(join(root, "docs", path), page);
    const card = `<a class="card" href="${path}"><h2>審査したカード ${index}</h2><p>配送条件を確認</p></a>`;
    home = home.replace(findCard(home, path), () => card);
    cards.push({ path, sha256: sha256(card) });
  }
  await writeFile(join(root, "docs", "index.html"), home);
  const pages = [];
  for (const path of [...PRODUCT_PAGES, EXPERIMENT_RANKING, EXPERIMENT_PAGE]) {
    pages.push({ path, sha256: sha256(await readDoc(root, path)) });
  }
  await writeJson(root, LOCK_FILE, { schemaVersion: 1, pages, cards });
  return { root, pages, cards };
}

async function snapshotOutputs(root, includeMtime = false) {
  const paths = [...SITE_OUTPUTS];
  const dirs = ["docs"];
  while (dirs.length) {
    const dir = dirs.pop();
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) dirs.push(path);
      else paths.push(path);
    }
  }
  const entries = await Promise.all(paths.sort().map(async (path) => {
    const file = join(root, path);
    const hash = sha256(await readFile(file));
    return [path, includeMtime ? { hash, mtime: (await stat(file, { bigint: true })).mtimeNs } : hash];
  }));
  return Object.fromEntries(entries);
}

test("generate-site: 3連続の再生成で承認済み記事・カード・既存実験を維持する", async (t) => {
  const { root, pages, cards } = await fixture(t);
  let previous;
  for (let round = 0; round < 3; round++) {
    assertSuccess(runGenerator(root));
    const home = (await readDoc(root, "index.html")).toString("utf-8");
    const sitemap = (await readDoc(root, "sitemap.xml")).toString("utf-8");
    const sitemapPaths = parseSitemapPaths(sitemap, SITE);
    const lastmods = await jsonAt(root, "sitemap-lastmod.json");
    for (const { path, sha256: hash } of pages) {
      const bytes = await readDoc(root, path);
      assert.equal(sha256(bytes), hash, path);
      assert(sitemapPaths.has(path), `sitemap missing: ${path}`);
      assert.equal(sitemap.split(`<loc>${SITE}/${path}</loc>`).length - 1, 1, path);
      assert.equal(lastmods[path].hash, contentHash(bytes.toString("utf-8")), path);
    }
    for (const { path, sha256: hash } of cards) {
      assert.equal(sha256(findCard(home, path)), hash, path);
      const html = (await readDoc(root, path)).toString("utf-8");
      assert.match(html, /hb\.afl\.rakuten\.co\.jp\/ichiba\/fixture-[01]\//);
      assert.match(html, /編集者による比較/);
      assert.match(html, /window\.gtag\?\.\("config", "G-FIXTURE123"\)/);
    }
    const experiment = (await readDoc(root, EXPERIMENT_RANKING)).toString("utf-8");
    assert.match(experiment, /href="senior-cat-food\.html"/);
    assert.match(experiment, /googletagmanager\.com\/gtag\/js/);
    assert.match(home, /カタログの商品名 2/);
    const current = await snapshotOutputs(root);
    if (previous) assert.deepEqual(current, previous);
    previous = current;
  }
});

const invalidCases = {
  "保護ファイルの変更": async (root) => {
    await writeFile(join(root, "docs", PRODUCT_PAGES[0]), "意図しない差替え");
  },
  "保護カードの変更": async (root) => {
    const home = (await readDoc(root, "index.html")).toString("utf-8");
    await writeFile(join(root, "docs", "index.html"), home.replace("審査したカード 0", "意図しない差替え"));
  },
  "保護カードの重複": async (root) => {
    const home = (await readDoc(root, "index.html")).toString("utf-8");
    await writeFile(join(root, "docs", "index.html"), home + findCard(home, PRODUCT_PAGES[0]));
  },
  "保護カードの再生成元なし": async (root) => {
    const articles = await jsonAt(root, "articles-data.json");
    await writeJson(root, "articles-data.json", articles.filter((item) => item.itemCode !== PRODUCT_CODES[0]));
  },
  "保護設定なし": async (root) => unlink(join(root, LOCK_FILE)),
  "保護設定の不正なパス": async (root) => {
    const lock = await jsonAt(root, LOCK_FILE);
    lock.pages[0].path = "articles/../index.html";
    await writeJson(root, LOCK_FILE, lock);
  },
  "保護ページと実験設定の矛盾": async (root) => {
    const path = "keyword-research/search-trial-pages.json";
    const config = await jsonAt(root, path);
    config.pages[0].searchIndexEnabled = false;
    await writeJson(root, path, config);
  },
};

for (const [name, tamper] of Object.entries(invalidCases)) {
  test(`generate-site: ${name}を検出すると公開出力に書かずに停止する`, async (t) => {
    const { root } = await fixture(t);
    await tamper(root);
    const before = await snapshotOutputs(root, true);
    const result = runGenerator(root);
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout || result.stderr);
    assert.match(result.stderr, /PUBLICATION_PROTECTION_|publication-protection\.json/);
    assert.deepEqual(await snapshotOutputs(root, true), before);
  });
}
