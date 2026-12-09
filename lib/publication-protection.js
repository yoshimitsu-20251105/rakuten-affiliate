import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";

const htmlPath = /^(?:articles|rankings|guides)\/[\p{L}\p{N}_-]+\.html$/u;
const digest = /^[a-f0-9]{64}$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function readRegularFile(path) {
  if (!(await lstat(path)).isFile()) throw new Error("PUBLICATION_PROTECTION_FILE_TYPE");
  return readFile(path);
}

function validateEntries(entries, kind) {
  if (!Array.isArray(entries)) throw new Error(`PUBLICATION_PROTECTION_INVALID_${kind}`);
  const paths = new Map();
  for (const entry of entries) {
    const { path, sha256 } = entry ?? {};
    if (Object.keys(entry ?? {}).length !== 2 || typeof path !== "string" || !htmlPath.test(path) ||
        typeof sha256 !== "string" || !digest.test(sha256) || path !== path.normalize("NFC") ||
        paths.has(path.toLowerCase())) {
      throw new Error(`PUBLICATION_PROTECTION_INVALID_${kind}`);
    }
    paths.set(path.toLowerCase(), { path, sha256 });
  }
  return [...paths.values()];
}

function extractCard(html, path) {
  const opening = `<a class="card" href="${path}">`;
  const start = html.indexOf(opening);
  const end = html.indexOf("</a>", start + opening.length);
  if (start === -1 || end === -1 || html.indexOf(opening, start + opening.length) !== -1 ||
      /<a\b/i.test(html.slice(start + opening.length, end))) {
    throw new Error(`PUBLICATION_PROTECTION_CARD_SLOT: ${path}`);
  }
  return html.slice(start, end + "</a>".length);
}

export async function loadPublicationProtection(manifestFile, docsDir) {
  const manifest = JSON.parse(await readRegularFile(manifestFile));
  if (manifest?.schemaVersion !== 1 || Object.keys(manifest).length !== 3) {
    throw new Error("PUBLICATION_PROTECTION_INVALID_MANIFEST");
  }
  const pageEntries = validateEntries(manifest.pages, "PAGES");
  const cardEntries = validateEntries(manifest.cards, "CARDS");
  if ((pageEntries.length || cardEntries.length) && !(await lstat(docsDir)).isDirectory()) {
    throw new Error("PUBLICATION_PROTECTION_DOCS_TYPE");
  }

  const pages = new Map();
  const checkedDirectories = new Set();
  for (const { path, sha256 } of pageEntries) {
    const directory = path.split("/")[0];
    if (!checkedDirectories.has(directory)) {
      if (!(await lstat(join(docsDir, directory))).isDirectory()) throw new Error("PUBLICATION_PROTECTION_DIRECTORY_TYPE");
      checkedDirectories.add(directory);
    }
    const bytes = await readRegularFile(join(docsDir, path));
    if (hash(bytes) !== sha256) throw new Error(`PUBLICATION_PROTECTION_PAGE_HASH: ${path}`);
    pages.set(path, bytes.toString("utf8"));
  }

  const cards = new Map();
  if (cardEntries.length) {
    const source = (await readRegularFile(join(docsDir, "index.html"))).toString("utf8");
    for (const { path, sha256 } of cardEntries) {
      if (!path.startsWith("articles/") || !pages.has(path)) {
        throw new Error(`PUBLICATION_PROTECTION_UNAPPROVED_CARD: ${path}`);
      }
      const card = extractCard(source, path);
      if (hash(card) !== sha256) throw new Error(`PUBLICATION_PROTECTION_CARD_HASH: ${path}`);
      cards.set(path, card);
    }
  }
  return { pages, cards };
}

export function retainProtectedCards(generatedHome, cards) {
  for (const [path, reviewedCard] of cards) {
    generatedHome = generatedHome.replace(extractCard(generatedHome, path), () => reviewedCard);
  }
  return generatedHome;
}
