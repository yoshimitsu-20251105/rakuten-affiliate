"""Read-only audit of the deployed HTML inventory. Write the JSON outside docs/."""
import argparse
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from hashlib import sha256
from html.parser import HTMLParser
import json
from pathlib import Path
import re
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
import xml.etree.ElementTree as ET

BASE = "https://yoshimitsu-20251105.github.io/rakuten-affiliate/"
ROOT = BASE.split("/rakuten-affiliate/")[0] + "/"
AGENTS = {
    "browser": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
    "googlebot_ua": ("Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) "
                     "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 "
                     "Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)"),
}


def normalized(url):
    parts = urlsplit(url)
    return parts._replace(path=quote(parts.path, safe="/%"), fragment="").geturl()


class Page(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links, self.canonical, self.robots, self.viewport = [], [], [], []
        self.main = False
        self.suppressed = set()
        self.text = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "main":
            self.main = True
        if tag in {"script", "style"}:
            self.suppressed.add(tag)
        if tag == "a" and attrs.get("href"):
            self.links.append(attrs["href"])
        if tag == "link" and "canonical" in (attrs.get("rel") or "").lower().split():
            self.canonical.append(attrs.get("href"))
        if tag == "meta":
            name = (attrs.get("name") or "").lower()
            if name in {"robots", "googlebot"}:
                self.robots.append([name, attrs.get("content")])
            if name == "viewport":
                self.viewport.append(attrs.get("content"))

    def handle_endtag(self, tag):
        if tag == "main":
            self.main = False
        self.suppressed.discard(tag)

    def handle_data(self, data):
        if self.main and not self.suppressed and data.strip():
            self.text.append(data.strip())


def get(url, agent, parse_html):
    redirects = []

    class Redirects(HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            redirects.append([code, req.full_url, newurl])
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    try:
        opener = build_opener(Redirects())
        try:
            response = opener.open(Request(url, headers={"User-Agent": AGENTS[agent]}), timeout=12)
        except HTTPError as error:
            response = error
        with response:
            raw = response.read()
            result = {
                "status": response.code, "final_url": response.url, "redirects": redirects,
                "content_type": response.headers.get("Content-Type"),
                "x_robots": response.headers.get_all("X-Robots-Tag", []),
                "sha256": sha256(raw).hexdigest(), "bytes": len(raw),
            }
            body = raw.decode(response.headers.get_content_charset() or "utf-8", errors="replace")
            if parse_html and response.headers.get_content_type() == "text/html":
                page = Page()
                page.feed(body)
                main = " ".join(page.text)
                result.update(canonical=page.canonical, robots=page.robots, viewport=page.viewport,
                              main_chars=len(main), main_sha256=sha256(main.encode()).hexdigest(),
                              links=sorted({normalized(urljoin(response.url, link))
                                            for link in page.links
                                            if normalized(urljoin(response.url, link)).startswith(BASE)}))
            if not parse_html:
                result["body"] = body
            return result
    except (URLError, OSError, ValueError) as error:
        return {"error": str(error), "redirects": redirects}


def inventory_graph(rows):
    incoming = defaultdict(set)
    for source, result in rows.items():
        if result.get("status") != 200:
            continue
        for target in result.get("links", []):
            incoming[target].add(source)
    depth = {BASE: 0}
    queue = deque(depth)
    while queue:
        source = queue.popleft()
        result = rows.get(source, {})
        if result.get("status") != 200:
            continue
        for target in result.get("links", []):
            if target in rows and target not in depth:
                depth[target] = depth[source] + 1
                queue.append(target)
    return incoming, depth


def run(docs):
    inventory = sorted({normalized(BASE + path.relative_to(docs).as_posix())
                        for path in docs.rglob("*.html")})
    metadata = [
        (ROOT + "robots.txt", False), (BASE + "robots.txt", False),
        *((BASE + name, False) for name in (
            "sitemap.xml", "sitemap-test.xml", "sitemap-diagnostic.xml", "sitemap-diagnostic.txt")),
    ]
    site = [(url, True) for url in [BASE, BASE.rstrip("/"), *inventory]]
    jobs = [(url, agent, html) for url, html in metadata + site for agent in AGENTS]
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda args: get(*args), jobs))
    by_url = defaultdict(dict)
    for (url, agent, _), result in zip(jobs, results):
        by_url[url][agent] = result
    incoming, depth = inventory_graph({url: value["browser"] for url, value in by_url.items()})
    sitemap = by_url[BASE + "sitemap.xml"]["browser"]
    try:
        sitemap_urls = [normalized(node.text) for node in
                        ET.fromstring(sitemap.get("body", "")).findall(".//{*}loc") if node.text]
    except ET.ParseError:
        sitemap_urls = None
    return {
        "observed_at": datetime.now(timezone.utc).isoformat(),
        "agents": AGENTS, "sitemap_urls": sitemap_urls,
        "metadata": {url: by_url[url] for url, _ in metadata},
        "aliases": {url: by_url[url] for url in [BASE, BASE.rstrip("/")]},
        "pages": {url: {"depth": depth.get(url), "inbound": sorted(incoming[url] - {url}),
                        **by_url[url]} for url in inventory},
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--docs", type=Path, default=Path("docs"))
    parser.add_argument("--output", type=Path, required=True)
    options = parser.parse_args()
    if not (options.docs / "index.html").is_file():
        parser.error("HTML inventory missing")
    with options.output.open("x", encoding="utf-8") as output:
        json.dump(run(options.docs), output, ensure_ascii=False, indent=2)
