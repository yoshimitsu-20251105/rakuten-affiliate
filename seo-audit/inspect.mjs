import { readdir, open } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { createWifClients } from "../experiment-measurement/google-live.js";
import { SITE_URL } from "../lib/site-config.js";

function decodedUrl(url) {
  try { return decodeURI(url); } catch { return url; }
}

function classify(row) {
  const canonicalDiffers = row.googleCanonical && decodedUrl(row.googleCanonical) !== decodedUrl(row.inspectionUrl);
  const coverage = (row.coverageState ?? "").toLowerCase();
  if (row.verdict === "PASS" && !canonicalDiffers) return "INDEXED";
  if (coverage.includes("unknown to google")) return "UNKNOWN_TO_GOOGLE";
  if (coverage.includes("discovered") && coverage.includes("not indexed")) return "DISCOVERED_NOT_INDEXED";
  if (coverage.includes("crawled") && coverage.includes("not indexed")) return "CRAWLED_NOT_INDEXED";
  if (/duplicate|alternate page/.test(coverage) || canonicalDiffers) {
    return "DUPLICATE_OR_ALTERNATE";
  }
  if (/noindex/.test(coverage) || ["BLOCKED_BY_META_TAG", "BLOCKED_BY_HTTP_HEADER"].includes(row.indexingState)) return "NOINDEX";
  if (/blocked|forbidden|not found|server error|redirect error|soft 404/.test(coverage) ||
    ["SOFT_404", "NOT_FOUND", "ACCESS_DENIED", "SERVER_ERROR", "REDIRECT_ERROR", "ACCESS_FORBIDDEN",
      "BLOCKED_ROBOTS_TXT", "BLOCKED_4XX"].includes(row.pageFetchState)) return "ACCESS_OR_FETCH";
  return "OTHER_OR_UNKNOWN";
}

async function inventory() {
  const docs = resolve("docs");
  const entries = await readdir(docs, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith(".html"))
    .map((entry) => resolve(entry.parentPath, entry.name).slice(docs.length + 1)
      .split(sep).map(encodeURIComponent).join("/")).sort();
}

async function sitemapSnapshot(client, siteUrl) {
  try {
    const { data } = await client.sitemaps.list({ siteUrl }, { retry: false, timeout: 15000 });
    return {
      sitemaps: (data?.sitemap ?? []).map(({ path, lastSubmitted, lastDownloaded, isPending, errors, warnings, contents }) => ({
        path, lastSubmitted, lastDownloaded, isPending, errors, warnings, contents,
      })),
    };
  } catch (error) {
    return { apiStatus: error.response?.status ?? "REQUEST_FAILED" };
  }
}

async function main() {
  const [flag, output, limitText = "20"] = process.argv.slice(2);
  const token = process.env.EXPERIMENT_GOOGLE_ACCESS_TOKEN;
  if (flag !== "--live" || !output || process.env.EXPERIMENT_GOOGLE_LIVE !== "true" || !token?.trim()) {
    throw new Error("LIVE_GATE_CLOSED");
  }
  const limit = Number(limitText);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 435) throw new Error("INVALID_LIMIT");
  const paths = await inventory();
  const articles = paths.filter((path) => path.startsWith("articles/"));
  const prioritized = [
    "index.html", "rankings/all.html", "rankings/senior-cat-food.html", "rankings/senior-dog-pork.html",
    "rankings/grain-free-cat-food.html", "rankings/grain-free-dog-food.html",
    "rankings/domestic-additive-free-dog-treats.html",
    ...articles.filter((_, index) => index % 32 === 0),
    ...paths.filter((path) => path.startsWith("rankings/")),
    ...paths,
  ];
  const selected = [...new Set(prioritized)].slice(0, limit);
  const { searchconsole } = createWifClients(token);
  const siteUrl = SITE_URL + "/";
  const file = await open(output, "wx", 0o600);
  try {
    const snapshot = await sitemapSnapshot(searchconsole, siteUrl);
    await file.write(JSON.stringify({ type: "sitemaps", siteUrl, observedAt: new Date().toISOString(), ...snapshot }) + "\n");
    if ([401, 403, 429].includes(snapshot.apiStatus)) throw new Error("API_ACCESS_OR_QUOTA");
    for (const path of selected) {
      const inspectionUrl = siteUrl + path;
      let data;
      try {
        ({ data } = await searchconsole.urlInspection.index.inspect({
          requestBody: { inspectionUrl, siteUrl, languageCode: "en-US" },
        }, { retry: false, timeout: 15000 }));
      } catch (error) {
        const status = error.response?.status;
        await file.write(JSON.stringify({ inspectionUrl, apiStatus: status ?? "REQUEST_FAILED" }) + "\n");
        if ([401, 403, 429].includes(status)) throw new Error("API_ACCESS_OR_QUOTA");
        continue;
      }
      const index = data?.inspectionResult?.indexStatusResult;
      const row = {
        inspectionUrl, verdict: index?.verdict ?? null, coverageState: index?.coverageState ?? null,
        lastCrawlTime: index?.lastCrawlTime ?? null, crawledAs: index?.crawledAs ?? null,
        robotsTxtState: index?.robotsTxtState ?? null, indexingState: index?.indexingState ?? null,
        pageFetchState: index?.pageFetchState ?? null, googleCanonical: index?.googleCanonical ?? null,
        userCanonical: index?.userCanonical ?? null, sitemap: index?.sitemap ?? null,
        referringUrls: index?.referringUrls ?? null,
      };
      await file.write(JSON.stringify({ ...row, classification: classify(row) }) + "\n");
    }
  } finally {
    await file.close();
  }
}

main().catch((error) => {
  const known = ["LIVE_GATE_CLOSED", "INVALID_LIMIT", "API_ACCESS_OR_QUOTA"];
  console.error(known.includes(error.message) ? error.message : "INSPECTION_FAILED");
  process.exitCode = 1;
});
