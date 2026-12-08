"""Create an offline, noindex copy of the site for editorial review."""
import argparse
from html import escape
import json
from pathlib import Path
import shutil

ROOT = Path(__file__).resolve().parent.parent


def insert_before(html, anchor, section):
    if html.count(anchor) != 1:
        raise ValueError(f"Expected one HTML insertion point: {anchor}")
    return html.replace(anchor, section + "\n" + anchor, 1)


def annotate(docs, editorial):
    sections = []
    for category, entries in editorial.items():
        links = []
        for slug, (heading, *paragraphs) in entries.items():
            path = docs / "rankings" / (slug + ".html")
            html = path.read_text(encoding="utf-8")
            body = "\n".join(f"<p>{escape(p)}</p>" for p in paragraphs)
            section = f'<section><h2>{escape(heading)}</h2>\n{body}\n</section>'
            html = insert_before(html, '<div class="table-scroll">', section)
            path.write_text(html, encoding="utf-8")
            links.append(f'<li><a href="rankings/{escape(slug)}.html">{escape(heading)}</a></li>')
        sections.append(f"<section><h3>{escape(category)}</h3><ul>{''.join(links)}</ul></section>")
    home = docs / "index.html"
    section = '<section><h2>用途別の比較ガイド</h2>' + "\n".join(sections) + "</section>"
    html = insert_before(home.read_text(encoding="utf-8"), "<h2>新着商品</h2>", section)
    home.write_text(html, encoding="utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="A new directory outside the repository")
    args = parser.parse_args()
    output = args.output.resolve()
    if output.is_relative_to(ROOT) or output.exists():
        parser.error("Output must be a new directory outside the repository")
    output.mkdir()
    source = ROOT / "docs"
    for name in ("index.html", "style.css"):
        shutil.copyfile(source / name, output / name)
    for name in ("articles", "rankings"):
        shutil.copytree(source / name, output / name)
    annotate(output, json.loads((ROOT / "seo-audit/editorial.json").read_text(encoding="utf-8")))
    for page in output.rglob("*.html"):
        html = page.read_text(encoding="utf-8")
        # Block production analytics and interactive scripts in the review copy.
        head = ('<meta name="robots" content="noindex,nofollow">\n'
                '<meta http-equiv="Content-Security-Policy" content="script-src \'none\'; connect-src \'none\'">')
        page.write_text(html.replace("<head>", "<head>\n" + head, 1), encoding="utf-8")
