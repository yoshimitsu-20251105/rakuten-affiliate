#!/usr/bin/env python3
"""Observe a fixed set of public GitHub Pages URLs without publishing anything."""
import hashlib
import json
import re
import subprocess
import tempfile
from functools import partial
from pathlib import Path
from urllib.parse import urljoin, urlsplit
from xml.etree import ElementTree

HOST = "yoshimitsu-20251105.github.io"
BASE = "https://" + HOST
PREFIX = "/rakuten-affiliate/"
NS = "{http://www.sitemaps.org/schemas/sitemap/0.9}"
MAX_BODY = 2_097_152
REDIRECT = {301, 302, 303, 307, 308}
TARGETS = {
    "host_robots": "/robots.txt",
    "sitemap": PREFIX + "sitemap.xml",
    "diagnostic_xml": PREFIX + "sitemap-diagnostic.xml",
    "diagnostic_txt": PREFIX + "sitemap-diagnostic.txt",
    "home": PREFIX,
    "historically_indexed": PREFIX + "rankings/all.html",
    "inspection_unknown": PREFIX + "rankings/%E8%82%89.html",
}
EXPECTED = {
    "sitemap": "1418eaf059fd62f3813cdd71f32b25b04ac15499fe81fa85e7c517bea8909af6",
    "diagnostic_xml": "b59ea20b2f063bf4ea1c50efe8e06568d1348a74cce315bba7f9e8a04c9c415a",
    "diagnostic_txt": "f9caf0025d57efaade342cf95fd712c32103ebc738f10b7283dec86fadec0246",
    "home": "96eec4157c20258d200042842766d408333288dec613aea2452b1256583cb7c6",
    "historically_indexed": "608d3a03e1b8bb0567cb48ce6fe8618ec647b6049615c6ad1ed81b9ea288b9b3",
    "inspection_unknown": "7fe0c3bceca0c3a9c042056d810af9807ba72a140ef681812a83647d058e9f32",
}
USER_AGENT = "rakuten-affiliate-public-http-review/1.0"
SIMULATED_GOOGLEBOT = ("Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) "
                       "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 "
                       "(compatible; Googlebot/2.1; +http://www.google.com/bot.html)")
EXPECTED_URLS = [BASE + PREFIX + "rankings/" + slug + ".html"
                 for slug in ("all", "senior-cat-food", "senior-dog-pork")]


def allowed(url):
    try:
        parsed = urlsplit(url)
        return parsed.scheme == "https" and parsed.netloc == HOST and not parsed.query and not parsed.fragment
    except ValueError:
        return False


def public_redirect(url):
    if not url:
        return None
    try:
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        return {"scheme": parsed.scheme, "host": host, "path": parsed.path,
                "query_present": bool(parsed.query), "fragment_present": bool(parsed.fragment)}
    except ValueError:
        return {"format": "INVALID"}


def fetch(url, *, user_agent=USER_AGENT):
    with tempfile.TemporaryDirectory() as work:
        path = Path(work) / "body"
        raw_headers = Path(work) / "headers"
        writeout = "%{http_code}\n%{http_connect}\n%{content_type}\n%{redirect_url}\n"
        process = subprocess.run(
            ["curl", "--disable", "--silent", "--show-error", "--proto", "=https",
             "--connect-timeout", "8", "--max-time", "12", "--max-filesize", str(MAX_BODY),
             "--user-agent", user_agent, "--dump-header", str(raw_headers),
             "--output", str(path), "--write-out", writeout, "--url", url],
            capture_output=True, text=True, timeout=16, check=False,
        )
        fields = (process.stdout.split("\n") + [""] * 4)[:4]
        headers = raw_headers.read_bytes() if raw_headers.exists() else b""
        return {
            "url": url, "origin_http": int(fields[0] or "0"),
            "proxy_connect": int(fields[1] or "0"), "content_type": fields[2] or None,
            "redirect": fields[3] or None, "curl_exit": process.returncode,
            "x_robots_tag": robots_headers(headers) if int(fields[0] or "0") else [],
        }, path.read_bytes() if path.exists() else None


def robots_headers(raw):
    blocks = re.split(br"\r?\n\r?\n", raw)
    final = next((block for block in reversed(blocks) if block.startswith(b"HTTP/")), b"")
    return [value.strip().decode("latin-1")
            for key, _, value in (line.partition(b":") for line in final.splitlines()[1:])
            if key.lower() == b"x-robots-tag"]


def trace(url, read=fetch):
    hops = []
    for index in range(6):
        row, body = read(url)
        hops.append(row)
        if row["curl_exit"] or not row["origin_http"]:
            outcome = "PROXY_CONNECT_REJECTED" if row["proxy_connect"] >= 400 and not row["origin_http"] else "TRANSPORT_ERROR"
            return hops, None, outcome
        if row["origin_http"] not in REDIRECT:
            return hops, body, "ORIGIN_RESPONSE"
        next_url = urljoin(url, row["redirect"] or "")
        if not row["redirect"] or not allowed(next_url):
            return hops, None, "REDIRECT_OUTSIDE_SCOPE_OR_INVALID"
        if index == 5 or any(hop["url"] == next_url for hop in hops):
            return hops, None, "REDIRECT_LIMIT_OR_LOOP"
        url = next_url
    raise AssertionError("unreachable")


def sitemap_urls(label, body):
    if not body or body.startswith(b"\xef\xbb\xbf"):
        return None
    try:
        if label in {"sitemap", "diagnostic_xml"}:
            if b"<!DOCTYPE" in body.upper() or b"<!ENTITY" in body.upper():
                return None
            root = ElementTree.fromstring(body.decode("utf-8", errors="strict"))
            if root.tag != NS + "urlset" or any(child.tag != NS + "url" for child in root):
                return None
            return [child.findtext(NS + "loc") for child in root]
        return body.decode("utf-8", errors="strict").splitlines()
    except (UnicodeError, ElementTree.ParseError):
        return None


def robots_status(row, body):
    """Conservative Google status class. Rule application is evaluated separately."""
    if row is None or row["curl_exit"] or not row["origin_http"]:
        return "UNKNOWN_NETWORK"
    status = row["origin_http"]
    if 400 <= status < 500 and status != 429:
        return "NO_RULES_FROM_HTTP_4XX"
    if 200 <= status < 300 and body is not None:
        return "RULES_BODY_RECEIVED"
    return "UNKNOWN_REQUIRES_FOLLOW_UP"


def basic_robots_directives(body):
    if len(body) > 512_000:
        return None
    try:
        text = body.decode("utf-8-sig", errors="strict")
    except UnicodeError:
        return None
    if re.search(r"<(?:html|!doctype)", text, re.I):
        return None
    groups = []
    agents = []
    seen_rules = False
    for line in text.splitlines():
        key, sep, val = line.partition("#")[0].partition(":")
        if not sep:
            continue
        key, val = key.strip().lower(), val.strip()
        if key == "user-agent" and val:
            if not re.fullmatch(r"(?:\*|[A-Za-z_-]+)", val):
                return None
            if seen_rules:
                agents = []
                seen_rules = False
            if not agents:
                groups.append((agents, []))
            agents.append(val.lower())
        elif key in {"allow", "disallow"} and agents:
            seen_rules = True
            if val:
                groups[-1][1].append((key, val))
    selected = [rules for agents, rules in groups if "googlebot" in agents]
    if not selected:
        selected = [rules for agents, rules in groups if "*" in agents]
    rules = [rule for group in selected for rule in group]
    # Plain absolute-path rules can be interpreted exactly for the audit's ASCII targets.
    # Other syntax is deliberately handed off to the documented Google parser.
    if any(not re.fullmatch(r"/[A-Za-z0-9/._-]*", path) for _, path in rules):
        return None
    return rules


def matching_rule(path, rules):
    matches = [(len(prefix), directive == "allow") for directive, prefix in rules if path.startswith(prefix)]
    return "ALLOWED_BASIC_RULES" if max(matches, default=(0, True))[1] else "DISALLOWED_BASIC_RULES"


def evaluate(label, hops, body, state):
    final = hops[-1]
    status = final["origin_http"]
    safe_hops = [hop | {"redirect": public_redirect(hop["redirect"])} for hop in hops]
    row = {"state": state, "hops": safe_hops, "body_sha256": hashlib.sha256(body).hexdigest() if body is not None else None}
    if label in EXPECTED:
        mime = (final["content_type"] or "").split(";", 1)[0].strip().lower()
        types = ({"application/xml", "text/xml"} if label in {"sitemap", "diagnostic_xml"}
                 else {"text/plain"} if label == "diagnostic_txt" else {"text/html"})
        row.update({"content_type_expected": mime in types, "payload_sha256_matches": row["body_sha256"] == EXPECTED[label]})
        if label in {"sitemap", "diagnostic_xml", "diagnostic_txt"}:
            urls = sitemap_urls(label, body)
            row["sitemap_url_count"] = len(urls) if urls is not None else None
            row["url_list_matches"] = (len(urls) == 435 and None not in urls and len(set(urls)) == 435
                                       if label == "sitemap" and urls is not None else urls == EXPECTED_URLS)
        row["result"] = ("MATCH" if state == "ORIGIN_RESPONSE" and status == 200 and all(
            (row["content_type_expected"], row["payload_sha256_matches"], row.get("url_list_matches", True)))
            else "UNKNOWN" if state != "ORIGIN_RESPONSE" else "MISMATCH")
    else:
        row["result"] = robots_status(final, body)
        if row["result"] == "RULES_BODY_RECEIVED":
            rules = basic_robots_directives(body)
            row["rules_interpretation"] = "BASIC_PATHS_ONLY" if rules is not None else "UNKNOWN_COMPLEX_OR_INVALID"
    return row


def probe(read=fetch):
    rows = {}
    root_rules = None
    for key, path in TARGETS.items():
        url = BASE + path
        try:
            hops, body, state = trace(url, read)
        except (OSError, subprocess.TimeoutExpired, ValueError):
            hops, body, state = [{"url": url, "origin_http": 0, "proxy_connect": 0, "content_type": None,
                                  "redirect": None, "curl_exit": None}], None, "TRANSPORT_ERROR"
        rows[key] = evaluate(key, hops, body, state)
        if key == "host_robots" and rows[key]["result"] == "RULES_BODY_RECEIVED":
            root_rules = basic_robots_directives(body)
        if key == "host_robots":
            continue
        root_status = rows["host_robots"]["result"]
        rows[key]["googlebot_rules_by_path"] = {
            urlsplit(hop["url"]).path: (
                "ALLOWED_NO_RULES_FROM_HTTP_4XX" if root_status == "NO_RULES_FROM_HTTP_4XX"
                else matching_rule(urlsplit(hop["url"]).path, root_rules) if root_rules is not None
                else "UNKNOWN")
            for hop in hops
        }
    return rows


def collect(read=fetch):
    return {
        "real_googlebot_observed": False,
        "expected_source": "6e181c6db3f8d2bacb3ec605f8a85e718b093100",
        "measurements": {
            mode: {"request_user_agent": agent, "observations": probe(partial(read, user_agent=agent))}
            for mode, agent in (("runner", USER_AGENT), ("simulated_googlebot_ua", SIMULATED_GOOGLEBOT))
        },
    }


if __name__ == "__main__":
    print(json.dumps(collect(), ensure_ascii=True, indent=2))
