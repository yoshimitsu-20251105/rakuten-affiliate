import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { preflightPublicationPaths, publicationPathKey } from "./publication-output.js";

const htmlPath = /^(?:articles|rankings|guides)\/[\p{L}\p{N}_-]+\.html$/u;
const digest = /^[a-f0-9]{64}$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function validateEntries(entries, kind) {
  if (!Array.isArray(entries)) throw new Error(`PUBLICATION_PROTECTION_INVALID_${kind}`);
  const paths = new Map();
  for (const entry of entries) {
    const { path, sha256 } = entry ?? {};
    if (Object.keys(entry ?? {}).length !== 2 || typeof path !== "string" || !htmlPath.test(path) ||
        typeof sha256 !== "string" || !digest.test(sha256)) {
      throw new Error(`PUBLICATION_PROTECTION_INVALID_${kind}`);
    }
    const key = publicationPathKey(path);
    if (paths.has(key)) throw new Error(`PUBLICATION_PROTECTION_INVALID_${kind}`);
    paths.set(key, { path, sha256 });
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

export async function loadPublicationProtection(root) {
  const manifestPath = "publication-protection.json";
  await preflightPublicationPaths(root, [manifestPath]);
  const manifestBytes = await readFile(join(root, manifestPath));
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  if (manifest?.schemaVersion !== 1 || Object.keys(manifest).length !== 3) {
    throw new Error("PUBLICATION_PROTECTION_INVALID_MANIFEST");
  }
  const pageEntries = validateEntries(manifest.pages, "PAGES");
  const cardEntries = validateEntries(manifest.cards, "CARDS");
  const sources = pageEntries.map(({ path }) => `docs/${path}`);
  if (cardEntries.length) sources.push("docs/index.html");
  await preflightPublicationPaths(root, sources);

  const pages = new Map();
  for (const { path, sha256 } of pageEntries) {
    const bytes = await readFile(join(root, "docs", path));
    if (hash(bytes) !== sha256) throw new Error(`PUBLICATION_PROTECTION_PAGE_HASH: ${path}`);
    pages.set(path, bytes.toString("utf8"));
  }

  const cards = new Map();
  if (cardEntries.length) {
    const source = await readFile(join(root, "docs", "index.html"), "utf8");
    for (const { path, sha256 } of cardEntries) {
      if (!path.startsWith("articles/") || !pages.has(path)) {
        throw new Error(`PUBLICATION_PROTECTION_UNAPPROVED_CARD: ${path}`);
      }
      const card = extractCard(source, path);
      if (hash(card) !== sha256) throw new Error(`PUBLICATION_PROTECTION_CARD_HASH: ${path}`);
      cards.set(path, card);
    }
  }
  return { pages, cards, manifestHash: hash(manifestBytes) };
}

export async function verifyPublicationProtection(root, expectedManifestHash) {
  const protection = await loadPublicationProtection(root);
  if (protection.manifestHash !== expectedManifestHash) {
    throw new Error("PUBLICATION_PROTECTION_MANIFEST_CHANGED");
  }
}

export function retainProtectedCards(generatedHome, cards) {
  for (const [path, reviewedCard] of cards) {
    generatedHome = generatedHome.replace(extractCard(generatedHome, path), () => reviewedCard);
  }
  return generatedHome;
}
