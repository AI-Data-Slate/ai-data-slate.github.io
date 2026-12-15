#!/usr/bin/env python3
"""Build sanity checks for the AI Data Slate site.

Run after build.py. Verifies every episode folder produced a page, YouTube IDs
are 11-character embed-safe tokens, transcripts are non-empty, internal links
and Slate Kit static assets resolve, Markdown tables render properly inside
scrollable wrappers, and mobile overflow guards exist in CSS.
"""
from __future__ import annotations

import argparse
import re
import sys
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import unquote, urlparse

YID = re.compile(r"^[A-Za-z0-9_-]{11}$")


class LinkParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.links: list[str] = []
        self.iframes: list[str] = []
        self.imgs: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        data = dict(attrs)
        if tag == "a":
            href = data.get("href")
            if href:
                self.links.append(href)
        if tag == "iframe":
            src = data.get("src")
            if src:
                self.iframes.append(src)
        if tag == "img":
            src = data.get("src")
            if src:
                self.imgs.append(src)


def check_internal(site: Path, refs: list[str], context: str, errors: list[str]) -> None:
    for ref in refs:
        parsed = urlparse(ref)
        if parsed.scheme or parsed.netloc:
            continue
        if not parsed.path:
            continue
        if not parsed.path.startswith("/"):
            errors.append(f"non-absolute internal ref {ref!r} in {context}")
            continue
        path = site / unquote(parsed.path.lstrip("/"))
        if not path.exists() and not (path / "index.html").exists():
            errors.append(f"broken internal ref {ref!r} in {context}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--episodes-dir", required=True, type=Path)
    ap.add_argument("--site-dir", default="_site", type=Path)
    args = ap.parse_args()
    root = args.episodes_dir.resolve()
    site = args.site_dir.resolve()
    errors: list[str] = []

    # Slate Kit assets & CSS regression guards
    required_assets = [
        "assets/style.css",
        "assets/transcript.js",
        "assets/art/dataslate_mark.svg",
        "assets/art/backdrop.jpg",
        "assets/art/gunmetal.jpg",
        "assets/art/brass.jpg",
        "assets/art/glass.jpg",
        "assets/art/parchment.jpg",
        "assets/art/seal_blank_512.webp",
        "assets/art/ferrum-bust.webp",
        "assets/art/skull-ix-bust.webp",
        "assets/fonts/cinzel-latin-900-normal.woff2",
        "assets/fonts/share-tech-mono-latin-400-normal.woff2",
        "assets/fonts/spectral-latin-500-normal.woff2",
        "assets/fonts/pirata-one-latin-400-normal.woff2",
        "assets/fonts/im-fell-english-latin-400-normal.woff2",
    ]
    for rel in required_assets:
        if not (site / rel).is_file():
            errors.append(f"missing required asset: {rel}")

    css_path = site / "assets/style.css"
    if css_path.is_file():
        css = css_path.read_text(encoding="utf-8")
        for needle in ("--slate-phosphor", "--slate-brass", "overflow-wrap: anywhere", ".table-wrap"):
            if needle not in css:
                errors.append(f"style.css missing expected rule/token: {needle}")

    folders = sorted(
        p for p in root.iterdir()
        if p.is_dir() and (re.match(r"^ep\d{2}-", p.name) or p.name == "cracking-rsa")
    )
    if not folders:
        errors.append("no episode folders found in source repo")
    for folder in folders:
        page_file = site / folder.name / "index.html"
        if not page_file.is_file():
            errors.append(f"missing generated page: {page_file}")
            continue
        text = page_file.read_text(encoding="utf-8")
        transcript = folder / "transcript.md"
        if transcript.is_file() and not transcript.read_text(encoding="utf-8").strip():
            errors.append(f"empty transcript: {transcript}")
        if 'class="cue"' not in text and "Pre-publication slate" not in text and "No transcript published yet" not in text:
            errors.append(f"no transcript cues or placeholder: {folder.name}")
        if "|---|" in text:
            errors.append(f"unparsed Markdown table separator found in {folder.name}")
        if "\x00T" in text or ">T0</a>" in text:
            errors.append(f"unexpanded inline_md token placeholder found in {folder.name}")
        parser = LinkParser()
        parser.feed(text)
        for src in parser.iframes:
            match = re.match(r'https://www\.youtube-nocookie\.com/embed/([^?"]+)', src)
            if not match or not YID.match(match.group(1)):
                errors.append(f"bad YouTube embed src in {folder.name}: {src}")
        check_internal(site, parser.links + parser.imgs, folder.name, errors)

    index = site / "index.html"
    if not index.is_file():
        errors.append("missing home page")
    else:
        index_text = index.read_text(encoding="utf-8")
        ep_folders = [f for f in folders if re.match(r"^ep\d{2}-", f.name)]
        latest_ep = ep_folders[-1].name if ep_folders else "ep09-ban-math"
        if f"/{latest_ep}/" not in index_text:
            errors.append(f"home page does not link to latest episode ({latest_ep})")
        parser = LinkParser()
        parser.feed(index_text)
        check_internal(site, parser.links + parser.imgs, "index.html", errors)
        if "Full episodes" not in index_text or "#archive" not in parser.links:
            errors.append("missing full episode archive shortcut")
        if (root / "shorts").is_dir() and "#shorts" not in parser.links:
            errors.append("missing Shorts shortcut")
        uploads = sorted(root.glob("ep[0-9][0-9]-*/README.md"))
        uploads += sorted(root.glob("shorts/*/README.md")) + list(root.glob("trailer/README.md"))
        for md in uploads:
            folder = md.parent.relative_to(root).as_posix()
            video = re.search(r"^Video: (\S+)$", md.read_text(encoding="utf-8"), re.M)
            repo = "https://github.com/AI-Data-Slate/episodes"
            if not video and folder.startswith("ep"):
                continue  # Pending episodes have no public watch link.
            if not video or video[1] not in parser.links:
                errors.append(f"missing video on homepage: {folder}")
            if f"{repo}/tree/main/{folder}" not in parser.links:
                errors.append(f"missing archive notes: {folder}")
            if not md.with_name("transcript.md").is_file() or f"{repo}/blob/main/{folder}/transcript.md" not in parser.links:
                errors.append(f"missing archive transcript: {folder}")

    feed = site / "feed.xml"
    if not feed.is_file():
        errors.append("missing feed.xml")
    else:
        try:
            root_el = ET.parse(feed).getroot()
            ns = {"a": "http://www.w3.org/2005/Atom"}
            if root_el.tag != "{http://www.w3.org/2005/Atom}feed":
                errors.append("feed.xml root is not Atom feed")
            entries = root_el.findall("a:entry", ns)
            dates = {item.findtext("a:id", "", ns).rstrip("/").split("/")[-1]:
                     item.findtext("a:updated", "", ns)[:10] for item in entries}
            for folder in folders:
                md = (folder / "README.md").read_text(encoding="utf-8")
                date = re.search(r"^Published: (\S+)$", md, re.M)
                if date and dates.get(folder.name) != date[1]:
                    errors.append(f"feed date disagrees with Published: {folder.name}")
            if len(entries) != len(folders):
                errors.append(f"feed has {len(entries)} entries, expected {len(folders)}")
        except ET.ParseError as exc:
            errors.append(f"feed.xml is not valid XML: {exc}")

    if errors:
        print("FAIL: " + "\n  ".join(errors), file=sys.stderr)
        return 1
    print(f"OK: {len(folders)} pages, Slate Kit assets, tables, embeds, transcripts, links and feed validated")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
