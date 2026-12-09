import hashlib
import importlib.util
from pathlib import Path
from urllib.parse import unquote
import unittest

this = Path(__file__).parent
spec = importlib.util.spec_from_file_location("probe", this / "pages-http-probe.py")
probe = importlib.util.module_from_spec(spec)
spec.loader.exec_module(probe)
root = this.resolve().parents[1]


def record(url, code, *, proxy=0, mime=None, redirect=None, exit_code=0):
    return {"url": url, "origin_http": code, "proxy_connect": proxy, "content_type": mime,
            "redirect": redirect, "curl_exit": exit_code}


class TestProbe(unittest.TestCase):
    def test_locked_public_source_bytes(self):
        for key in probe.EXPECTED:
            path = unquote(probe.TARGETS[key].removeprefix(probe.PREFIX)) or "index.html"
            body = (root / "docs" / path).read_bytes()
            self.assertEqual(hashlib.sha256(body).hexdigest(), probe.EXPECTED[key])
            mime = ("application/xml; charset=utf-8" if key in {"sitemap", "diagnostic_xml"}
                    else "text/plain; charset=utf-8" if key == "diagnostic_txt" else "text/html; charset=utf-8")
            row = record(probe.BASE + probe.TARGETS[key], 200, mime=mime)
            self.assertEqual(probe.evaluate(key, [row], body, "ORIGIN_RESPONSE")["result"], "MATCH")
            self.assertEqual(probe.evaluate(key, [row], body+b"\n", "ORIGIN_RESPONSE")["result"], "MISMATCH")
            row.update(content_type="application/octet-stream")
            self.assertEqual(probe.evaluate(key, [row], body, "ORIGIN_RESPONSE")["result"], "MISMATCH")

    def test_proxy_rejection_remains_unknown(self):
        def connect(url):
            return record(url, 0, proxy=403, exit_code=56), None
        results = probe.probe(connect)
        self.assertEqual(results["diagnostic_xml"]["state"], "PROXY_CONNECT_REJECTED")
        self.assertEqual(results["diagnostic_xml"]["result"], "UNKNOWN")
        self.assertEqual(results["host_robots"]["result"], "UNKNOWN_NETWORK")

    def test_discriminates_real_404_429_503(self):
        for status, result in [(404,"NO_RULES_FROM_HTTP_4XX"),(429,"UNKNOWN_REQUIRES_FOLLOW_UP"),
                               (503,"UNKNOWN_REQUIRES_FOLLOW_UP")]:
            row = record(probe.BASE+"/robots.txt", status, proxy=200)
            self.assertEqual(probe.robots_status(row, b""), result)

    def test_same_host_redirect(self):
        start = probe.BASE+"/robots.txt"
        end = probe.BASE+"/canonical-robots.txt"
        replies = {start: (record(start, 301, redirect="canonical-robots.txt"), None),
                   end: (record(end, 200), b"body")}
        hops, body, state = probe.trace(start, read=replies.__getitem__)
        self.assertEqual([hop["origin_http"] for hop in hops], [301, 200])
        self.assertEqual(state, "ORIGIN_RESPONSE")
        self.assertEqual(body, b"body")

    def test_external_redirect_and_loop_stop(self):
        start = probe.BASE+"/robots.txt"
        for dest, result in [("https://other.example/robots.txt","REDIRECT_OUTSIDE_SCOPE_OR_INVALID"),
                             ("/robots.txt","REDIRECT_LIMIT_OR_LOOP")]:
            with self.subTest(dest=dest):
                def reply(url):
                    self.assertEqual(url, start)
                    return record(url, 302, redirect=dest), None
                hops, _, state = probe.trace(start, read=reply)
                self.assertEqual(len(hops), 1)
                self.assertEqual(state, result)

    def test_basic_robot_group_and_longest_rule(self):
        body = (b"User-agent: *\nDisallow: /\n\n"
                b"User-agent: Googlebot\nDisallow: /rakuten-affiliate/\n"
                b"Allow: /rakuten-affiliate/rankings/all.html\n"
                b"User-agent: Bingbot\nAllow: /\n")
        rules = probe.basic_robots_directives(body)
        self.assertEqual(probe.matching_rule(probe.TARGETS["diagnostic_xml"], rules), "DISALLOWED_BASIC_RULES")
        self.assertEqual(probe.matching_rule(probe.PREFIX+"rankings/all.html", rules), "ALLOWED_BASIC_RULES")

    def test_reports_complex_or_html_unknown(self):
        self.assertIsNone(probe.basic_robots_directives(b"User-agent: *\nDisallow: /*foo$\n"))
        self.assertIsNone(probe.basic_robots_directives(b"User-agent: Googlebot*\nDisallow: /\n"))
        self.assertIsNone(probe.basic_robots_directives(b"<!DOCTYPE html><p>404</p>"))
        self.assertIsNone(probe.basic_robots_directives(b"\xff"))

    def test_invalid_xml_rejected(self):
        self.assertIsNone(probe.sitemap_urls("diagnostic_xml", b"<!DOCTYPE a [<!ENTITY x 'z'>]><urlset/>"))
        self.assertIsNone(probe.sitemap_urls("diagnostic_xml", b"<?xml version='1.0'?><different/>"))

    def test_robots_applied_to_each_target(self):
        def reply(url):
            rules = b"User-agent: Googlebot\nDisallow: /rakuten-affiliate/\n"
            return record(url, 200), rules
        got = probe.probe(reply)
        self.assertEqual(set(got), set(probe.TARGETS))
        for key, path in probe.TARGETS.items():
            if key != "host_robots":
                self.assertEqual(got[key]["googlebot_rules_by_path"], {path: "DISALLOWED_BASIC_RULES"})

    def test_user_agents_are_measured_separately(self):
        calls = []

        def reply(url, *, user_agent):
            calls.append((url, user_agent))
            status = 404 if user_agent == probe.USER_AGENT else 429
            return record(url, status), b""

        report = probe.collect(reply)
        self.assertFalse(report["real_googlebot_observed"])
        modes = report["measurements"]
        self.assertEqual(len(calls), 2 * len(probe.TARGETS))
        for mode, agent, result in (("runner", probe.USER_AGENT, "NO_RULES_FROM_HTTP_4XX"),
                                    ("simulated_googlebot_ua", probe.SIMULATED_GOOGLEBOT,
                                     "UNKNOWN_REQUIRES_FOLLOW_UP")):
            self.assertEqual(modes[mode]["request_user_agent"], agent)
            self.assertEqual(modes[mode]["observations"]["host_robots"]["result"], result)

    def test_origin_header_uses_only_final_http_block(self):
        raw = (b"HTTP/1.1 200 Connection established\r\nX-Robots-Tag: proxy\r\n\r\n"
               b"HTTP/2 200 OK\r\nX-Robots-Tag: googlebot: noindex\r\nx-robots-tag: nofollow\r\n\r\n")
        self.assertEqual(probe.robots_headers(raw), ["googlebot: noindex", "nofollow"])


if __name__ == "__main__":
    unittest.main()
