import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rename, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { publicationPathKey } from "../../lib/publication-output.js";
import { contentHash, parseSitemapPaths } from "../../lib/sitemap-lastmod.js";

const PROJECT = fileURLToPath(new URL("../../", import.meta.url));
const SITE = "https://yoshimitsu-20251105.github.io/rakuten-affiliate";
const LOCK_FILE = "publication-protection.json";
const EXPERIMENT_RANKING = "rankings/petfood-sougou.html";
const EXPERIMENT_PAGE = "rankings/senior-cat-food.html";
const PRODUCT_CODES = ["kanidokoro:10000048", "kouragumi:10000367"];
const PRODUCT_PAGES = PRODUCT_CODES.map((code) => `articles/${code.replace(":", "_")}.html`);
const SITE_OUTPUTS = ["articles-data.json", "sitemap-lastmod.json"];
const ORDINARY_ARTICLE = "docs/articles/ordinary_item.html";
const SEARCH_TRIAL_CONFIG = "keyword-research/search-trial-pages.json";
const VICTIM_DIR = "outside-publication";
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
  const entries = [];
  const pending = [...SITE_OUTPUTS, "docs", VICTIM_DIR];
  while (pending.length) {
    const path = pending.pop();
    const file = join(root, path);
    const stat = await lstat(file, { bigint: true }).catch((error) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (!stat) continue;
    if (stat.isDirectory()) {
      pending.push(...(await readdir(file)).map((name) => join(path, name)));
    }
    const hash = stat.isSymbolicLink() ? `link:${await readlink(file)}` :
      stat.isDirectory() ? "directory" : sha256(await readFile(file));
    entries.push([path, includeMtime ? { hash, mtime: stat.mtimeNs, links: stat.nlink } : hash]);
  }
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

test("生成パスはUnicode正規形とWindowsで使えるファイル名に限定する", () => {
  assert.equal(publicationPathKey("docs/rankings/パスタ.html"), "DOCS/RANKINGS/パスタ.HTML");
  for (const path of [
    "docs/rankings/ハ\u309aスタ.html", "docs/articles/CON.html",
    "docs/articles/Com¹.html", "docs/articles/product.html:stream",
    "docs/articles/product.html.", "docs\\articles\\product.html",
  ]) assert.throws(() => publicationPathKey(path), /PUBLICATION_PROTECTION_INVALID_PATH/);
});

async function aliasToArchivedCopy(root, output, kind) {
  const victimDir = join(root, VICTIM_DIR);
  await mkdir(victimDir);
  const target = join(victimDir, "keep");
  const file = join(root, output);
  await cp(file, target);
  await unlink(file);
  if (kind === "hard") await link(target, file);
  else await symlink(target, file, "file");
}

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
    const config = await jsonAt(root, SEARCH_TRIAL_CONFIG);
    config.pages[0].searchIndexEnabled = false;
    await writeJson(root, SEARCH_TRIAL_CONFIG, config);
  },
  "生成記事が保護記事へのシンボリックリンク": async (root) => {
    const article = join(root, ORDINARY_ARTICLE);
    await unlink(article);
    await symlink(join(root, "docs", PRODUCT_PAGES[0]), article, "file");
  },
  "記事の親ディレクトリがジャンクションまたはシンボリックリンク": async (root) => {
    const directory = join(root, "docs", "articles");
    const target = join(root, VICTIM_DIR);
    await rename(directory, target);
    await symlink(target, directory, process.platform === "win32" ? "junction" : "dir");
  },
  "生成の後半にあるsitemapが領域外ファイルとハードリンク": async (root) => {
    await aliasToArchivedCopy(root, "docs/sitemap.xml", "hard");
  },
  "生成の最後にあるlastmodが領域外ファイルとハードリンク": async (root) => {
    await aliasToArchivedCopy(root, "sitemap-lastmod.json", "hard");
  },
  "トップが領域外ファイルへのシンボリックリンク": async (root) => {
    await aliasToArchivedCopy(root, "docs/index.html", "symbolic");
  },
  "robots.txtが領域外ファイルとハードリンク": async (root) => {
    await aliasToArchivedCopy(root, "docs/robots.txt", "hard");
  },
  "商品台帳が領域外ファイルとハードリンク": async (root) => {
    await aliasToArchivedCopy(root, "articles-data.json", "hard");
  },
  "記事ファイル名への変換で正規URLが重複": async (root) => {
    const articles = await jsonAt(root, "articles-data.json");
    await writeJson(root, "selected-products.json", [{ ...articles.at(-1), itemCode: "ordinary/item" }]);
  },
  "記事ファイル名の大文字小文字を無視すると正規URLが重複": async (root) => {
    const articles = await jsonAt(root, "articles-data.json");
    await writeJson(root, "selected-products.json", [{ ...articles.at(-1), itemCode: "ordinary:ITEM" }]);
  },
  "既存記事名の大文字小文字が生成先と衝突": async (root) => {
    const middle = join(root, "docs", "articles", "temporary.html");
    await rename(join(root, ORDINARY_ARTICLE), middle);
    await rename(middle, join(root, "docs", "articles", "Ordinary_item.html"));
  },
  "検索試験のパスが上位ディレクトリに抜ける": async (root) => {
    const config = await jsonAt(root, SEARCH_TRIAL_CONFIG);
    config.pages[0].path = "rankings/../index.html";
    await writeJson(root, SEARCH_TRIAL_CONFIG, config);
  },
  "検索試験と生成ランキングの正規URLが重複": async (root) => {
    const config = await jsonAt(root, SEARCH_TRIAL_CONFIG);
    config.pages.push({ ...config.pages[0], slug: "petfood-sougou", path: EXPERIMENT_RANKING });
    await writeJson(root, SEARCH_TRIAL_CONFIG, config);
  },
  "後から読む検索試験HTMLのcanonicalが別のページを指す": async (root) => {
    const config = await jsonAt(root, SEARCH_TRIAL_CONFIG);
    const path = "rankings/late-trial.html";
    config.pages.push({ ...config.pages[0], slug: "late-trial", path });
    await writeJson(root, SEARCH_TRIAL_CONFIG, config);
    await writeFile(join(root, "docs", path), `<link rel="canonical" href="${SITE}/${EXPERIMENT_PAGE}">\n`);
  },
  "検索試験のHTMLが保護記事とハードリンク": async (root) => {
    const config = await jsonAt(root, SEARCH_TRIAL_CONFIG);
    const path = "rankings/alias-trial.html";
    config.pages.push({ ...config.pages[0], slug: "alias-trial", path });
    await writeJson(root, SEARCH_TRIAL_CONFIG, config);
    await link(join(root, "docs", EXPERIMENT_PAGE), join(root, "docs", path));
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
    assert.match(result.stderr, /PUBLICATION_PROTECTION_|publication-protection\.json|検索公開試験設定が不正/);
    assert.deepEqual(await snapshotOutputs(root, true), before);
  });
}
