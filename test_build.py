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
import tempfile
import xml.etree.ElementTree as ET
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import quote, unquote, urlparse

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


def check_nine(text: str, context: str, errors: list[str]) -> None:
    """Floating Nine needs his script, and visitors need the switch that hides him."""
    if '<script src="/assets/nine.js" defer></script>' not in text:
        errors.append(f"floating Nine script missing in {context}")
    if '<span hidden> · <button type="button" class="sk-nine-toggle">' not in text:
        errors.append(f"floating Nine switch missing in {context}")


def check_parsers(errors: list[str]) -> None:
    """Regression checks for timestamp parsing and guest speaker classes (no episodes needed)."""
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import build

    cases = [(("00", "35", None), 35), (("00", "59", None), 59), (("12", "05", None), 725),
             (("1", "02", "03"), 3723), (("00", "35", "07"), 35 * 60 + 7)]
    for args, want in cases:
        if build.seconds(*args) != want:
            errors.append(f"seconds{args} = {build.seconds(*args)}, expected {want}")
    m = build.CHAPTER.match("- 00:35 Cold open")
    if not m or build.Chapter("x", build.seconds(*m.groups()[:3]), "00:35").url("abcdefghijk") != "https://youtu.be/abcdefghijk?t=35":
        errors.append("chapter [00:35] must link to ?t=35")
    for who, cls in [("The Inquisitor", "speaker-inquisitor"), ("THE SCUM MASTER", "speaker-scum"),
                     ("Ferrum", "speaker-ferrum"), ("Os Capitis IX", "speaker-ix"), ("Some Clip", "speaker-clip")]:
        if build._speaker_class(who) != cls:
            errors.append(f"_speaker_class({who!r}) = {build._speaker_class(who)!r}, expected {cls!r}")


def check_extras(errors: list[str]) -> None:
    """Hermes extras cards from throwaway packages (no episodes needed)."""
    import build

    def render(readme: str | None, name: str = "demo") -> str:
        with tempfile.TemporaryDirectory() as tmp:
            root, assets = Path(tmp) / "src", Path(tmp) / "assets"
            assets.mkdir()
            root.mkdir()
            (root / "outside.png").write_bytes(b"x")
            if readme is not None:
                package = root / "themes" / name
                package.mkdir(parents=True)
                (package / "shot.png").write_bytes(b"x")
                (package / "README.md").write_text(readme, encoding="utf-8")
            try:
                html = build.hermes_extras(root, assets)
            except SystemExit as exc:
                return f"EXIT {exc}"
            if readme is not None and not (assets / "extras" / f"themes-{name}.png").is_file():
                errors.append(f"extras preview not copied: {name}")
            return html

    base = "# Demo\n\nA theme.\n\n![Shot](shot.png)\n\n"
    cases = [
        ("no packages", render(None), ""),
        ("no image", render("# Demo\n\nA theme.\n"), "needs a preview image"),
        ("missing image", render(base.replace("shot.png", "gone.png")), "not found"),
        ("escaping image", render(base.replace("shot.png", "../../outside.png")), "outside the package"),
        ("install link", render(base + "## Quick install\n"), "/themes/demo#quick-install\""),
        ("install variant", render(base + "### Quick install steps\n"), "/themes/demo#quick-install-steps\""),
        ("folder with space", render(base, "big demo"), "/assets/extras/themes-big%20demo.png"),
    ]
    for label, got, want in cases:
        if (want not in got) if want else got:
            errors.append(f"hermes_extras {label}: expected {want!r}, got {got[:120]!r}")
    if ">Install<" in render(base + "## Uninstall\n"):
        errors.append("hermes_extras: Uninstall heading must not produce an Install link")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--episodes-dir", required=True, type=Path)
    ap.add_argument("--site-dir", default="_site", type=Path)
    args = ap.parse_args()
    root = args.episodes_dir.resolve()
    site = args.site_dir.resolve()
    errors: list[str] = []
    from test_lens import check_lens
    check_lens(site, errors)
    check_parsers(errors)
    check_extras(errors)
    css = (Path(__file__).resolve().parent / "static" / "style.css").read_text(encoding="utf-8")
    for cls in ("speaker-inquisitor", "speaker-scum"):
        if f".{cls}" not in css:
            errors.append(f"style.css lacks .{cls}")

    # Slate Kit assets & CSS regression guards
    required_assets = [
        "assets/style.css",
        "assets/transcript.js",
        "assets/nine.js",
        "assets/art/nine-sheet.webp",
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
        check_nine(text, folder.name, errors)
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
        check_nine(index_text, "index.html", errors)
        if "/voidhold/" not in parser.links:
            errors.append("index.html: missing Play VOIDHOLD link")
        game = site / "voidhold" / "index.html"
        source = Path(__file__).resolve().parent / "voidhold" / "index.html"
        if not game.is_file() or not source.is_file() or game.read_bytes() != source.read_bytes():
            errors.append("VOIDHOLD: standalone game missing or modified during publish")
        else:
            game_html = game.read_text(encoding="utf-8")
            if game_html.count("data:image/webp;base64,") < 2 or not all(
                s in game_html for s in ("VOIDHOLD", "<script>", "new-sector", "deploy-plan")
            ):
                errors.append("VOIDHOLD: expected an embedded, playable release")
            if re.search(r'<(?:script|link|img)\b[^>]*\b(?:src|href)\s*=\s*["\'](?!data:)', game_html, re.I):
                errors.append("VOIDHOLD: game must not depend on external assets")
        if "Full episodes" not in index_text or "#archive" not in parser.links:
            errors.append("missing full episode archive shortcut")
        if (root / "shorts").is_dir() and "#shorts" not in parser.links:
            errors.append("missing Shorts shortcut")
        packages = [md for kind in ("pets", "themes") for md in sorted(root.glob(f"{kind}/*/README.md"))]
        if packages and ('id="extras"' not in index_text or "/#extras" not in parser.links):
            errors.append("missing Hermes extras section or nav link")
        for md in packages:
            folder = md.parent.relative_to(root).as_posix()
            if f"https://github.com/AI-Data-Slate/episodes/tree/main/{quote(folder)}" not in parser.links:
                errors.append(f"missing Hermes extra on homepage: {folder}")
            # check_internal above proves each referenced image exists in the built site.
            if not any(src.startswith(f"/assets/extras/{quote(folder.replace('/', '-'))}.") for src in parser.imgs):
                errors.append(f"missing Hermes extra preview on homepage: {folder}")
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
