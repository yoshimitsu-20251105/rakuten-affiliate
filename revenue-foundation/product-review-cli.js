import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { assertReportRoot, writeAtomicReport } from "../lib/atomic-report.js";
import { collectRakutenProduct, containsConfiguredRakutenCredential } from "./rakuten-product-provider.js";
import { prepareProductReview } from "./product-review.js";

const docs = fileURLToPath(new URL("../docs/", import.meta.url));
const json = async (path) => JSON.parse(await readFile(path, "utf8"));
const stat = (path) => lstat(path).catch((error) => {
  if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
  throw error;
});

async function reportRoot(input) {
  const directory = await realpath(input);
  assertReportRoot(directory, new Set());
  // A sibling linked worktree can also publish files. Check each real ancestor.
  for (let parent = directory;; parent = dirname(parent)) {
    const marker = join(parent, ".git");
    const entry = await stat(marker);
    if (entry?.isFile() || entry?.isSymbolicLink() || await stat(join(marker, "HEAD")) ||
        (await stat(join(parent, "objects")) && await stat(join(parent, "HEAD")))) {
      throw new Error("OUTPUT_IN_GIT_TREE");
    }
    if (dirname(parent) === parent) return directory;
  }
}

async function siteFiles(root, files = new Map(), prefix = "") {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const key = `${prefix}${entry.name}`;
    const file = join(root, entry.name);
    if (entry.isDirectory()) await siteFiles(file, files, `${key}/`);
    if (entry.isFile() && (key.endsWith(".html") || key === "sitemap.xml")) files.set(key, await readFile(file, "utf8"));
  }
  return files;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    live: { type: "boolean" }, "verified-register": { type: "string" }, "as-of": { type: "string" },
  } });
  if (positionals.length !== 3 || values.live && values["as-of"]) throw new Error("INVALID_PRODUCT_REVIEW_COMMAND");
  const [input, output, runId] = positionals;
  const [brief, root, files, register] = await Promise.all([
    json(input), reportRoot(output), siteFiles(docs), values["verified-register"] ? json(values["verified-register"]) : null,
  ]);
  const collection = values.live ? await collectRakutenProduct({
    itemCode: brief.itemCode, merchantUrl: brief.merchantUrl, rankingGenreId: brief.rankingGenreId,
  }) : undefined;
  const result = prepareProductReview({ brief, siteFiles: files, collection, trustedRegister: register,
    gaMeasurementId: process.env.GA_MEASUREMENT_ID,
    asOf: values["as-of"] ?? new Date().toISOString() });
  const filesToWrite = {
    "review.html": result.preview,
    "approval-candidate.txt": result.candidate,
    "review.json": result.report,
    "sns-review.txt": result.social,
  };
  if (Object.values(filesToWrite).some((value) => containsConfiguredRakutenCredential(
    typeof value === "string" ? value : JSON.stringify(value)))) throw new Error("RAKUTEN_CREDENTIAL_IN_OUTPUT");
  await writeAtomicReport(root, runId, filesToWrite);
  process.stdout.write(`${result.report.status}\n`);
}

main().catch(() => {
  process.stderr.write("PRODUCT_REVIEW_FAILED\n");
  process.exitCode = 1;
});
