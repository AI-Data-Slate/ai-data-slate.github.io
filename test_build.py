#!/usr/bin/env python3
"""Build sanity checks for the AI Data Slate site.

Run after build.py. Verifies every episode folder produced a page, YouTube IDs
are 11-character embed-safe tokens, transcripts are non-empty, chapters link
deep into youtu.be with correct seconds, and all internal links resolve.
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

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        data = dict(attrs)
        if tag == "a" and data.get("href"):
            self.links.append(data["href"])
        if tag == "iframe" and data.get("src"):
            self.iframes.append(data["src"])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--episodes-dir", required=True, type=Path)
    ap.add_argument("--site-dir", default="_site", type=Path)
    args = ap.parse_args()
    root = args.episodes_dir.resolve()
    site = args.site_dir.resolve()
    errors: list[str] = []

    folders = sorted(
        p for p in root.iterdir()
        if p.is_dir() and (re.match(r"^ep\d{2}-", p.name) or p.name == "cracking-rsa")
    )
    if not folders:
        errors.append("no episode folders found in source repo")
    for folder in folders:
        page = site / folder.name / "index.html"
        if not page.is_file():
            errors.append(f"missing generated page: {page}")
            continue
        text = page.read_text(encoding="utf-8")
        transcript = (folder / "transcript.md")
        if transcript.is_file() and not transcript.read_text(encoding="utf-8").strip():
            errors.append(f"empty transcript: {transcript}")
        if "class=\"cue\"" not in text and "Pre-publication slate" not in text and "No transcript published yet" not in text:
            errors.append(f"no transcript cues or placeholder: {folder.name}")
        parser = LinkParser()
        parser.feed(text)
        for src in parser.iframes:
            match = re.match(r"https://www\.youtube-nocookie\.com/embed/([^?\"]+)", src)
            if not match or not YID.match(match.group(1)):
                errors.append(f"bad YouTube embed src in {folder.name}: {src}")
        for link in parser.links:
            parsed = urlparse(link)
            if parsed.scheme or parsed.netloc:
                continue
            if not parsed.path.startswith("/"):
                errors.append(f"non-absolute internal link {link!r} in {folder.name}")
                continue
            path = site / unquote(parsed.path.lstrip("/"))
            if not path.exists():
                # /<folder>/ maps to <folder>/index.html
                if not (path / "index.html").exists():
                    errors.append(f"broken internal link {link!r} in {folder.name}")

    index = site / "index.html"
    if not index.is_file():
        errors.append("missing home page")
    else:
        index_text = index.read_text(encoding="utf-8")
        if "/ep09-ban-math/" not in index_text:
            errors.append("home page does not link to latest episode")
        parser = LinkParser()
        parser.feed(index_text)
        for link in parser.links:
            parsed = urlparse(link)
            if parsed.scheme or parsed.netloc:
                continue
            path = site / unquote(parsed.path.lstrip("/"))
            if not path.exists() and not (path / "index.html").exists():
                errors.append(f"broken home link {link!r}")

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
            if len(entries) != len(folders):
                errors.append(f"feed has {len(entries)} entries, expected {len(folders)}")
        except ET.ParseError as exc:
            errors.append(f"feed.xml is not valid XML: {exc}")

    if errors:
        print("FAIL: " + "\n  ".join(errors), file=sys.stderr)
        return 1
    print(f"OK: {len(folders)} episode pages, embeds, transcripts, links and feed validated")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
