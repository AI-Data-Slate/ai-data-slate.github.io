#!/usr/bin/env python3
"""Build the AI Data Slate static site from the episodes repository.

Zero third-party dependencies. Run from the site repo root:

    python3 build.py --episodes-dir ../episodes --out _site

Themed with the shared Slate Kit visual vocabulary (gunmetal & brass cogitator
housing, recessed phosphor-green CRT glass, aged parchment writs, oxblood wax
seals, and show cast sprites). The episodes repository remains the single
source of truth: every epNN-* directory (plus standalone experiments) becomes
a page and Atom feed entry.
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import re
import shutil
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

import lens

SITE_URL = "https://ai-data-slate.github.io"
REPO_URL = "https://github.com/AI-Data-Slate/episodes"
CHANNEL_URL = "https://www.youtube.com/@AIDataSlate"
STATIC_DIR = Path(__file__).resolve().parent / "static"

YOUTUBE_ID = re.compile(
    r"(?:youtu\.be/|youtube\.com/(?:watch\?v=|shorts/|embed/))([A-Za-z0-9_-]{11})"
)
CHAPTER = re.compile(r"^[-*]?\s*`?(\d{1,2}):(\d{2})(?::(\d{2}))?`?\s+(.+?)\s*$")
TIMESTAMP = re.compile(r"^##\s+\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s*(.+?)\s*$")


def esc(text: str) -> str:
    return html.escape(text, quote=True)


def to_roman(num: int) -> str:
    vals = [
        (100, "C"), (90, "XC"), (50, "L"), (40, "XL"),
        (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I"),
    ]
    out: list[str] = []
    for v, sym in vals:
        while num >= v:
            out.append(sym)
            num -= v
    return "".join(out) or "I"


def video_ids(text: str) -> list[str]:
    seen: list[str] = []
    for match in YOUTUBE_ID.finditer(text):
        if match.group(1) not in seen:
            seen.append(match.group(1))
    return seen


def seconds(a: str, b: str, c: str | None = None) -> int:
    """Timestamp -> seconds. Two fields are ``MM:SS`` (the episodes' format), three are ``HH:MM:SS``."""
    if c is None:
        return int(a or 0) * 60 + int(b)
    return int(a or 0) * 3600 + int(b) * 60 + int(c)


def slug_title(line: str, fallback: str) -> str:
    line = line.strip().lstrip("#").strip()
    return line or fallback


def split_lens_metadata(text: str) -> tuple[list[str], str]:
    """Separate ``Slate Lens:`` release metadata from the rest of a README.

    Metadata sits above the first ``##`` heading and outside fenced examples.
    """
    values: list[str] = []
    kept: list[str] = []
    fence = ""
    in_header = True
    for line in text.splitlines():
        marker = re.match(r"\s*(`{3,}|~{3,})(.*)$", line)
        if fence:
            if marker and marker[1].startswith(fence) and not marker[2].strip():
                fence = ""
        elif marker:
            fence = marker[1]
        elif re.match(r"##+\s", line):
            in_header = False
        elif in_header and line.startswith("Slate Lens:"):
            values.append(line.partition(":")[2].strip())
            continue
        kept.append(line)
    return values, "\n".join(kept)


def first_paragraph(text: str) -> str:
    started = False
    lines: list[str] = []
    for line in split_lens_metadata(text)[1].splitlines():
        stripped = line.strip()
        if not started:
            if stripped and not stripped.startswith(("#", "Video:", "Published:", "|", "```", "-", "*")):
                started = True
                lines.append(stripped)
        elif stripped:
            lines.append(stripped)
        elif lines:
            break
    return " ".join(lines)[:320]


def section(text: str, name: str) -> str:
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if re.match(rf"^##\s+{re.escape(name)}\s*$", line.strip(), re.I):
            out: list[str] = []
            for following in lines[i + 1:]:
                if re.match(r"^##\s+", following.strip()):
                    break
                out.append(following)
            return "\n".join(out).strip()
    return ""


def inline_md(text: str, base: str = "") -> str:
    """Render safe inline Markdown (links, code, bold, italic, bare URLs)."""
    tokens: list[str] = []

    def stash(fragment: str) -> str:
        idx = len(tokens)
        tokens.append(fragment)
        return f"\x00T{idx}\x00"

    def code_sub(m: re.Match[str]) -> str:
        return stash(f"<code>{esc(m.group(1))}</code>")

    text = re.sub(r"`([^`]+)`", code_sub, text)

    def link_sub(m: re.Match[str]) -> str:
        label_raw, href_raw = m.group(1), m.group(2).strip()
        if base and not re.match(r"^[a-z]+:", href_raw) and not href_raw.startswith(("/", "#")):
            href_raw = base + href_raw.lstrip("./")
        label = esc(label_raw)
        label = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", label)
        label = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", label)
        return stash(f'<a href="{esc(href_raw)}">{label}</a>')

    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", link_sub, text)
    text = esc(text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", text)

    def bare_url(m: re.Match[str]) -> str:
        raw = m.group(1)
        trail = ""
        while raw and raw[-1] in ".,;:":
            trail = raw[-1] + trail
            raw = raw[:-1]
        return f'<a class="bare-url" href="{raw}">{raw}</a>{trail}'

    text = re.sub(r"(?<![\"'>=])(https?://[^\s<>()\x00]+)", bare_url, text)
    for idx in range(len(tokens) - 1, -1, -1):
        text = text.replace(f"\x00T{idx}\x00", tokens[idx])
    return text


def _split_table_row(line: str) -> list[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|"):
        s = s[:-1]
    return [cell.strip() for cell in s.split("|")]


def _is_table_sep(line: str) -> bool:
    s = line.strip()
    if "|" not in s:
        return False
    cells = _split_table_row(s)
    return bool(cells) and all(re.match(r"^:?-{3,}:?$", c) for c in cells)


def markdown_body(text: str, base: str = "") -> str:
    """Safe Markdown renderer with GFM tables, nested lists, and fenced code."""
    lines = text.splitlines()
    out: list[str] = []
    i = 0
    n = len(lines)
    list_stack: list[tuple[str, int]] = []  # (tag, indent)

    def close_lists(target_indent: int = -1) -> None:
        while list_stack and list_stack[-1][1] >= target_indent:
            tag, _ = list_stack.pop()
            out.append(f"</{tag}>")

    while i < n:
        raw = lines[i]
        line = raw.rstrip()
        stripped = line.strip()

        # Fenced code block
        if stripped.startswith("```"):
            close_lists()
            lang = stripped[3:].strip()
            code_lines: list[str] = []
            i += 1
            while i < n and not lines[i].strip().startswith("```"):
                code_lines.append(esc(lines[i].rstrip()))
                i += 1
            if i < n:
                i += 1
            lang_attr = f' data-lang="{esc(lang)}"' if lang else ""
            out.append(f"<pre{lang_attr}><code>" + "\n".join(code_lines) + "</code></pre>")
            continue

        if not stripped:
            close_lists()
            i += 1
            continue

        # GFM Table
        if "|" in stripped and i + 1 < n and _is_table_sep(lines[i + 1]):
            close_lists()
            headers = _split_table_row(stripped)
            i += 2
            rows: list[list[str]] = []
            while i < n and lines[i].strip() and "|" in lines[i]:
                rows.append(_split_table_row(lines[i]))
                i += 1
            ths = "".join(f"<th>{inline_md(h, base)}</th>" for h in headers)
            trs = []
            for r in rows:
                padded = r + [""] * max(0, len(headers) - len(r))
                tds = "".join(f"<td>{inline_md(c, base)}</td>" for c in padded[: len(headers)])
                trs.append(f"<tr>{tds}</tr>")
            out.append(
                '<div class="table-wrap"><table class="sk-table">'
                f"<thead><tr>{ths}</tr></thead><tbody>{''.join(trs)}</tbody></table></div>"
            )
            continue

        # Heading
        heading = re.match(r"^(#{1,5})\s+(.*)$", stripped)
        if heading:
            close_lists()
            level = min(max(len(heading.group(1)), 3), 4)
            out.append(f"<h{level}>{inline_md(heading.group(2), base)}</h{level}>")
            i += 1
            continue

        # Unordered or ordered list item
        ul_m = re.match(r"^(\s*)[-*]\s+(.*)$", line)
        ol_m = re.match(r"^(\s*)\d+\.\s+(.*)$", line)
        if ul_m or ol_m:
            m = ul_m or ol_m
            assert m is not None
            indent = len(m.group(1).expandtabs(2))
            tag = "ul" if ul_m else "ol"
            while list_stack and list_stack[-1][1] > indent:
                old_tag, _ = list_stack.pop()
                out.append(f"</{old_tag}>")
            if not list_stack or list_stack[-1][1] < indent:
                out.append(f"<{tag}>")
                list_stack.append((tag, indent))
            elif list_stack[-1][0] != tag:
                old_tag, _ = list_stack.pop()
                out.append(f"</{old_tag}>")
                out.append(f"<{tag}>")
                list_stack.append((tag, indent))
            out.append(f"<li>{inline_md(m.group(2), base)}</li>")
            i += 1
            continue

        close_lists()
        out.append(f"<p>{inline_md(stripped, base)}</p>")
        i += 1

    close_lists()
    return "\n".join(out)


@dataclass
class Chapter:
    label: str
    start: int
    timestamp: str

    def url(self, video: str) -> str:
        return f"https://youtu.be/{video}?t={self.start}"


@dataclass
class Entry:
    folder: str
    title: str
    description: str
    video: str
    readme: str
    transcript: str
    chapters: list[Chapter]
    sources: str
    disclosure: str
    lab_readme: str
    lab_results: str
    lab_files: list[str]
    kind: str
    published: str

    @property
    def url(self) -> str:
        return f"{SITE_URL}/{self.folder}/"

    @property
    def thumb(self) -> str:
        return f"https://i.ytimg.com/vi/{self.video}/maxresdefault.jpg" if self.video else ""

    @property
    def thumb_fallback(self) -> str:
        return f"https://i.ytimg.com/vi/{self.video}/mqdefault.jpg" if self.video else ""

    @property
    def code_tag(self) -> str:
        m = re.match(r"^ep(\d{2})-", self.folder)
        return f"EP{m.group(1)}" if m else "LAB"

    @property
    def roman_numeral(self) -> str:
        m = re.match(r"^ep(\d{2})-", self.folder)
        return to_roman(int(m.group(1))) if m else "L"

    @property
    def has_lab(self) -> bool:
        return bool(self.lab_files or self.lab_readme or self.lab_results)


def publication_date(readme: str) -> str:
    # Dates in citations and lab logs are not upload dates.
    match = re.search(r"^Published: (\d{4}-\d{2}-\d{2})$", readme, re.M)
    return dt.date.fromisoformat(match[1]).isoformat() if match else ""


def parse_entry(path: Path, repo_root: Path) -> Entry:
    readme = (path / "README.md").read_text(encoding="utf-8") if (path / "README.md").exists() else ""
    transcript = (path / "transcript.md").read_text(encoding="utf-8") if (path / "transcript.md").exists() else ""
    title = slug_title(next((line for line in readme.splitlines() if line.startswith("# ")), ""), path.name)
    ids = video_ids(readme + "\n" + transcript)
    video = ids[0] if ids else ""
    description = first_paragraph(readme)
    chapters: list[Chapter] = []
    for line in section(readme, "Chapters").splitlines():
        match = CHAPTER.match(line.strip())
        if match:
            h, m, s, label = match.groups()
            chapters.append(Chapter(label, seconds(h, m, s), f"{h}:{m}" + (f":{s}" if s else "")))
    lab_readme = (path / "lab" / "README.md").read_text(encoding="utf-8") if (path / "lab" / "README.md").exists() else ""
    lab_results = (path / "lab" / "RESULTS.md").read_text(encoding="utf-8") if (path / "lab" / "RESULTS.md").exists() else ""
    lab_files: list[str] = []
    lab_dir = path / "lab"
    if lab_dir.is_dir():
        lab_files = sorted(
            str(p.relative_to(repo_root))
            for p in lab_dir.iterdir()
            if p.is_file() and p.suffix in {".py", ".ipynb", ".json", ".md", ".jsonl"}
        )
    kind = "episode" if re.match(r"^ep\d{2}-", path.name) else "experiment"
    published = publication_date(readme)
    return Entry(
        folder=path.name, title=title, description=description, video=video,
        readme=readme, transcript=transcript, chapters=chapters,
        sources=section(readme, "Sources"), disclosure=section(readme, "Disclosure"),
        lab_readme=lab_readme, lab_results=lab_results, lab_files=lab_files,
        kind=kind, published=published,
    )


def wax_seal(line1: str, line2: str) -> str:
    return (
        '<div class="sk-seal" aria-hidden="true">'
        '<img src="/assets/art/seal_blank_512.webp" alt="" width="88" height="88">'
        f'<span class="sk-seal-text"><span>{esc(line1)}</span><span>{esc(line2)}</span></span>'
        "</div>"
    )


def page(
    title: str,
    description: str,
    station_numeral: str,
    station_title: str,
    station_sub: str,
    station_crumb: str,
    seal_lines: tuple[str, str],
    stage_body: str,
    stats: tuple[int, int, str],
    url: str = "",
    image: str = "",
    extra_head: str = "",
    active_nav: str = "archive",
) -> str:
    canonical = url or SITE_URL + "/"
    og_image = f'<meta property="og:image" content="{esc(image)}">' if image else ""
    ep_count, lab_count, latest_tag = stats
    nav_cls = lambda key: ' class="is-active"' if active_nav == key else ""
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{esc(title)} · AI Data Slate</title>
<meta name="description" content="{esc(description)}">
<link rel="canonical" href="{esc(canonical)}">
<meta property="og:type" content="website">
<meta property="og:title" content="{esc(title)}">
<meta property="og:description" content="{esc(description)}">
<meta property="og:url" content="{esc(canonical)}">
{og_image}
<link rel="icon" type="image/svg+xml" href="/assets/art/dataslate_mark.svg">
<link rel="alternate" type="application/atom+xml" title="AI Data Slate feed" href="/feed.xml">
<link rel="stylesheet" href="/assets/style.css">
<script src="/assets/nine.js" defer></script>
{extra_head}
</head>
<body>
<div class="sk-candles-l" aria-hidden="true"></div>
<div class="sk-candles-r" aria-hidden="true"></div>
<header class="sk-mast">
  <div class="sk-mast-inner">
    <a class="sk-brand" href="/">
      <img class="sk-mark" src="/assets/art/dataslate_mark.svg" alt="AI Data Slate" width="34" height="44">
      <span class="sk-brand-text">
        <span class="sk-brand-title">AI Data Slate</span>
        <span class="sk-brand-sub"><span class="sk-link-dot" aria-hidden="true"></span><span class="sk-link-word">LINK HELD</span> · ARCHIVE COGITATOR</span>
      </span>
    </a>
    <nav class="sk-nav" aria-label="Primary">
      <a href="/#archive"{nav_cls('archive')}><span class="nav-num">I</span>Archive</a>
      <a href="/#labs"{nav_cls('labs')}><span class="nav-num">II</span>Labs</a>
      <a href="/#extras"><span class="nav-num">III</span>Extras</a>
      <a href="{CHANNEL_URL}"><span class="nav-num">IV</span>YouTube</a>
      <a href="{REPO_URL}"><span class="nav-num">V</span>GitHub</a>
      <a href="/feed.xml"><span class="nav-num">VI</span>Feed</a>
    </nav>
    <div class="sk-kpis" aria-label="Archive counters">
      <div class="sk-kpi"><span class="sk-kpi-v">{ep_count}</span><span class="sk-kpi-l">Episodes</span></div>
      <div class="sk-kpi"><span class="sk-kpi-v">{lab_count}</span><span class="sk-kpi-l">Labs</span></div>
      <div class="sk-kpi"><span class="sk-kpi-v">{esc(latest_tag)}</span><span class="sk-kpi-l">Latest</span></div>
    </div>
  </div>
</header>

<div class="sk-shell">
  <div class="sk-station-head">
    <span class="sk-numeral" aria-hidden="true">{esc(station_numeral)}</span>
    <div class="sk-station-text">
      <p class="sk-crumb">{station_crumb}</p>
      <h1>{esc(station_title)}</h1>
      <p class="sk-station-sub">{esc(station_sub)}</p>
    </div>
    {wax_seal(seal_lines[0], seal_lines[1])}
  </div>

  <main class="sk-housing">
    <span class="sk-corner tl" aria-hidden="true"></span>
    <span class="sk-corner tr" aria-hidden="true"></span>
    <span class="sk-corner bl" aria-hidden="true"></span>
    <span class="sk-corner br" aria-hidden="true"></span>
    <div class="sk-brass-frame">
      <div class="sk-stage">
        {stage_body}
      </div>
    </div>
  </main>
</div>

<footer class="sk-foot">
  <div class="sk-status-rail">
    <span class="sk-eq" aria-hidden="true"></span>
    <span class="sk-status-text">+++ ARCHIVE NOMINAL · SYNTHETIC HOSTS, REAL RECEIPTS +++</span>
    <span class="sk-eq" aria-hidden="true"></span>
  </div>
  <p class="sk-foot-links">AI Data Slate · <a href="{CHANNEL_URL}">@AIDataSlate</a> · <a href="{REPO_URL}">Episodes Repo</a> · <a href="/feed.xml">Atom Feed</a><span hidden> · <button type="button" class="sk-nine-toggle">Hide Nine</button></span></p>
</footer>
</body>
</html>"""


def embed(video: str, title: str, badge: str = "PICT-FEED") -> str:
    if not video:
        return (
            '<div class="sk-player"><div class="sk-no-video">'
            "<strong>Pre-publication slate</strong>"
            "No video linked yet — the pict-display lights up as soon as the YouTube URL lands in the episode README."
            "</div></div>"
        )
    return f"""<div class="sk-player">
  <div class="sk-player-screen">
    <iframe src="https://www.youtube-nocookie.com/embed/{esc(video)}" title="{esc(title)} — {esc(badge)}" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe>
  </div>
  <div class="sk-plaque">
    <span>{esc(badge)} · ID {esc(video)}</span>
    <a href="https://youtu.be/{esc(video)}">Watch on YouTube ↗</a>
  </div>
</div>"""


def _speaker_class(speaker: str) -> str:
    low = speaker.lower()
    if "inquisitor" in low:
        return "speaker-inquisitor"
    if "scum master" in low:
        return "speaker-scum"
    if "ferrum" in low or "adept" in low:
        return "speaker-ferrum"
    if "ix" in low or "nine" in low or "skull" in low or "capitis" in low:
        return "speaker-ix"
    if "primus" in low:
        return "speaker-primus"
    return "speaker-clip"


def transcript_html(text: str) -> str:
    if not text.strip():
        return "<p>No transcript published yet.</p>"
    out: list[str] = []
    for raw in text.splitlines()[1:]:
        line = raw.strip()
        if not line or line.startswith("Video:"):
            continue
        heading = TIMESTAMP.match(line)
        if heading:
            h, m, s, label = heading.groups()
            anchor = f"t-{seconds(h, m, s)}"
            stamp = f"{h}:{m}" + (f":{s}" if s else "")
            out.append(
                f'<h3 id="{anchor}" data-time="{seconds(h, m, s)}">{esc(label)} <small>[{esc(stamp)}]</small></h3>'
            )
            continue
        cue = re.match(r"^\*\*\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s+(.+?):\*\*\s*(.*)$", line)
        if cue:
            h, m, s, speaker, words = cue.groups()
            sp_cls = _speaker_class(speaker)
            stamp = f"{h}:{m}" + (f":{s}" if s else "")
            out.append(
                f'<p class="cue"><span class="stamp" data-time="{seconds(h, m, s)}">[{stamp}]</span> '
                f'<strong class="{sp_cls}">{esc(speaker)}:</strong> {esc(words)}</p>'
            )
            continue
        if line.startswith("##"):
            out.append(f"<h3>{esc(line.lstrip('#').strip())}</h3>")
        elif line.startswith("Generated from"):
            continue
        elif line:
            out.append(f"<p>{esc(line)}</p>")
    return "\n".join(out)


def lens_link(readme: str) -> str:
    """One optional canonical episode link, validated against the shipped lesson set."""
    lines = split_lens_metadata(readme)[0]
    if not lines:
        return ""
    slug = lines[0].removeprefix(f"{SITE_URL}/lens/#")
    if len(lines) != 1 or slug not in lens.LESSONS or lines[0] != f"{SITE_URL}/lens/#{slug}":
        raise ValueError(f"Expected one canonical Slate Lens experiment, got {lines!r}")
    return f'<a href="/lens/#{slug}">Try {esc(lens.LESSONS[slug])}</a>'


def post_page(entry: Entry, stats: tuple[int, int, str]) -> str:
    jump_links: list[str] = []
    experiment = lens_link(entry.readme)  # validates the metadata even before release
    if experiment and entry.video:
        jump_links.append(experiment)
    if entry.chapters:
        jump_links.append('<a href="#chapters">Chapters</a>')
    jump_links.append('<a href="#summary">Summary</a>')
    if entry.has_lab:
        jump_links.append('<a href="#lab">Lab &amp; Results</a>')
    if entry.sources:
        jump_links.append('<a href="#sources">Sources</a>')
    jump_links.append('<a href="#transcript-wrap">Transcript</a>')
    jump_bar = f'<nav class="sk-jump" aria-label="On this page">{"".join(jump_links)}</nav>'

    chapters_html = ""
    if entry.chapters:
        links = "".join(
            f'<li><a href="{c.url(entry.video)}"><span class="sk-ch-time">[{esc(c.timestamp)}]</span><span>{esc(c.label)}</span></a></li>'
            if entry.video
            else f'<li><span class="sk-ch-time">[{esc(c.timestamp)}]</span><span>{esc(c.label)}</span></li>'
            for c in entry.chapters
        )
        chapters_html = (
            '<section class="sk-panel sk-corners" id="chapters">'
            f'<div class="sk-sec-head"><h2>Chapters</h2><span class="sk-sec-meta">{len(entry.chapters)} timestamps</span></div>'
            f'<ol class="sk-chapters">{links}</ol></section>'
        )

    base = f"{REPO_URL}/blob/main/{entry.folder}/"
    summary_md = section(entry.readme, "Summary") or entry.description
    summary_html = (
        '<section class="sk-panel sk-corners sk-prose" id="summary">'
        '<div class="sk-sec-head"><h2>Dispatch Summary</h2><span class="sk-sec-meta">Brief</span></div>'
        f"{markdown_body(summary_md, base)}</section>"
    )

    lab_html = ""
    if entry.has_lab:
        files = "".join(
            f'<li><a href="{REPO_URL}/blob/main/{quote(f)}">{esc(Path(f).name).replace("_", "_<wbr>").replace("-", "-<wbr>")}</a></li>'
            for f in entry.lab_files
        )
        lab_html = (
            '<section class="sk-panel sk-corners sk-prose" id="lab">'
            f'<div class="sk-sec-head"><h2>Reproducible Lab</h2><span class="sk-sec-meta">{len(entry.lab_files)} files · run it yourself</span></div>'
            + (markdown_body(entry.lab_readme, base + "lab/") if entry.lab_readme else "")
            + (f"<h3>Lab Results</h3>{markdown_body(entry.lab_results, base + 'lab/')}" if entry.lab_results else "")
            + (f'<h3>Manifest</h3><ul class="sk-file-grid">{files}</ul>' if files else "")
            + "</section>"
        )

    sources_html = ""
    if entry.sources:
        sources_html = (
            '<section class="sk-panel sk-corners sk-sources" id="sources">'
            '<div class="sk-sec-head"><h2>Primary Sources</h2><span class="sk-sec-meta">Verified citations</span></div>'
            f"{markdown_body(entry.sources, base)}</section>"
        )

    disclosure_html = ""
    if entry.disclosure:
        disclosure_html = (
            '<aside class="sk-writ" aria-label="Disclosure">'
            '<div class="sk-writ-head"><span class="sk-writ-kicker">Production &amp; AI Disclosure</span>'
            '<span class="sk-writ-stamp">OPENLY AI-MADE</span></div>'
            f"{markdown_body(entry.disclosure, base)}"
            '<div class="sk-writ-seal" aria-hidden="true">'
            '<img src="/assets/art/seal_blank_512.webp" alt="" width="58" height="58">'
            '<span>REAL<br>RECEIPTS</span></div>'
            "</aside>"
        )

    transcript_section = (
        '<section class="sk-panel sk-corners" id="transcript-wrap">'
        '<div class="sk-transcript-head">'
        '<div><div class="sk-sec-head" style="border:0;margin:0;padding:0"><h2>Full Transcript</h2></div></div>'
        '<div class="sk-transcript-controls">'
        '<input id="transcript-search" type="search" placeholder="Filter transcript..." aria-label="Filter transcript">'
        '<span class="sk-match-count" id="transcript-count"></span>'
        "</div></div>"
        '<details class="sk-transcript-details" open>'
        '<summary>Toggle timestamped console log</summary>'
        f'<div class="transcript" id="transcript">{transcript_html(entry.transcript)}</div>'
        "</details></section>"
    )

    stage_body = f"""<article class="post-body">
<section class="sk-panel sk-corners">
  {embed(entry.video, entry.title, entry.code_tag + ' PICT-FEED')}
  {jump_bar}
</section>
{chapters_html}
{summary_html}
{lab_html}
{sources_html}
{disclosure_html}
{transcript_section}
</article>"""

    crumb = f'<a href="/">← All Slates</a> · {esc(entry.code_tag)} · {esc(entry.kind.upper())}'
    if entry.published:
        crumb += f' · {esc(entry.published)}'
    seal = ("LAB", "VERIFIED") if entry.has_lab else (("SOURCE", "CITED") if entry.sources else ("SLATE", "SEALED"))
    active = "labs" if entry.kind == "experiment" else "archive"
    return page(
        title=entry.title,
        description=entry.description,
        station_numeral=entry.roman_numeral,
        station_title=entry.title,
        station_sub=entry.description,
        station_crumb=crumb,
        seal_lines=seal,
        stage_body=stage_body,
        stats=stats,
        url=entry.url,
        image=entry.thumb,
        extra_head='<script src="/assets/transcript.js" defer></script>',
        active_nav=active,
    )


def archive_links(folder: str, video: str, published: str, readme: str = "") -> str:
    path = quote(folder)
    date = f'<time>{esc(published)}</time>' if published else ''
    return (
        f'<div class="sk-archive-links">{date}'
        f'<a href="{esc(video)}">Watch</a>'
        f'<a href="{REPO_URL}/tree/main/{path}">Notes</a>'
        f'<a href="{REPO_URL}/blob/main/{path}/transcript.md">Transcript</a>{lens_link(readme)}</div>'
    )


def extra_archive(root: Path) -> str:
    # Keep the channel trailer and Shorts out of the numbered episode feed.
    sections = []
    for anchor, heading, pattern in (
        ("shorts", "Shorts", "shorts/*/README.md"),
        ("trailer", "Channel trailer", "trailer/README.md"),
    ):
        cards = []
        for md in sorted(root.glob(pattern)):
            text = md.read_text(encoding="utf-8")
            match = re.search(r"^Video: (https://(?:youtube\.com/shorts/|youtu\.be/)[\w-]{11})$", text, re.M)
            if not match:
                continue
            folder = md.parent.relative_to(root).as_posix()
            title = slug_title(text.splitlines()[0], folder)
            published = publication_date(text)
            links = archive_links(folder, match[1], published, text)
            card = (f'<article class="sk-ep-card"><div class="sk-ep-body">'
                    f'<h3>{esc(title)}</h3></div>{links}</article>')
            cards.append((published, card))
        if cards:
            cards.sort(key=lambda pair: pair[0], reverse=True)
            sections.append(
                f'<section class="sk-panel sk-corners" id="{anchor}">'
                f'<div class="sk-sec-head"><h2>{heading}</h2></div>'
                f'<div class="sk-grid">{"".join(card for _, card in cards)}</div></section>'
            )
    return "\n".join(sections)


def hermes_extras(root: Path, assets_out: Path) -> str:
    """Cards for Hermes add-ons: one per pets/* and themes/* package, each needing a preview image."""
    cards = []
    for badge, pattern in (("Pet", "pets/*/README.md"), ("Theme", "themes/*/README.md")):
        for md in sorted(root.glob(pattern)):
            text = md.read_text(encoding="utf-8")
            folder = md.parent.relative_to(root).as_posix()
            shot = re.search(r"^!\[([^\]]*)\]\(([^):]+)\)$", text, re.M)
            if not shot:
                raise SystemExit(f"{folder}: README.md needs a preview image on its own line, e.g. ![Preview](preview/shot.webp)")
            source = (md.parent / shot[2]).resolve()
            if md.parent.resolve() not in source.parents:
                raise SystemExit(f"{folder}: preview image {shot[2]} is outside the package")
            if not source.is_file():
                raise SystemExit(f"{folder}: preview image {shot[2]} not found")
            name = folder.replace("/", "-") + source.suffix
            (assets_out / "extras").mkdir(exist_ok=True)
            shutil.copyfile(source, assets_out / "extras" / name)
            title = slug_title(text.splitlines()[0], folder)
            blurb = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", first_paragraph(text))
            blurb = re.sub(r"[`*]", "", blurb)
            href = f"{REPO_URL}/tree/main/{quote(folder)}"
            heading = re.search(r"^#{2,4}\s+((?:quick\s+)?install\b.*?)\s*$", text, re.I | re.M)
            anchor = re.sub(r"[^\w\- ]", "", heading[1].lower()).replace(" ", "-") if heading else ""
            install = f'<a href="{href}#{quote(anchor)}">Install</a>' if anchor else ""
            cards.append(
                '<article class="sk-archive-item">'
                f'<a class="sk-ep-card" href="{href}">'
                f'<div class="sk-ep-thumb sk-extra-thumb"><img loading="lazy" src="/assets/extras/{quote(name)}" alt="{esc(shot[1])}">'
                f'<span class="sk-ep-badge">{badge}</span></div>'
                f'<div class="sk-ep-body"><h3>{esc(title)}</h3><p>{esc(blurb)}</p></div></a>'
                f'<div class="sk-archive-links">{install}<a href="{href}">Files</a></div></article>'
            )
    if not cards:
        return ""
    return (
        '<section class="sk-panel sk-corners" id="extras">'
        '<div class="sk-sec-head"><h2>Hermes extras</h2><span class="sk-sec-meta">Free add-ons for Hermes Agent</span></div>'
        f'<div class="sk-grid">{"".join(cards)}</div></section>'
    )


def home_page(entries: list[Entry], stats: tuple[int, int, str], extras: str, add_ons: str = "") -> str:
    shorts_link = '<a class="sk-btn-ghost" href="#shorts">Browse Shorts</a>' if 'id="shorts"' in extras else ""
    episodes = [e for e in entries if e.kind == "episode"]
    experiments = [e for e in entries if e.kind == "experiment" or e.has_lab]
    featured = episodes[0] if episodes else entries[0]

    ep_cards: list[str] = []
    for e in episodes:
        lamps = ['<span class="sk-lamp">VIDEO</span>'] if e.video else ['<span class="sk-lamp is-amber">PENDING</span>']
        if e.transcript.strip():
            lamps.append('<span class="sk-lamp is-verdigris">TRANSCRIPT</span>')
        if e.has_lab:
            lamps.append('<span class="sk-lamp is-amber">LAB</span>')
        if e.video:
            thumb_block = (
                f'<div class="sk-ep-thumb">'
                f'<img loading="lazy" src="{esc(e.thumb)}" alt="{esc(e.title)}" '
                f'onerror="this.onerror=null;this.src=\'{esc(e.thumb_fallback)}\';" width="640" height="360">'
                f'<span class="sk-ep-badge">{esc(e.code_tag)}</span></div>'
            )
        else:
            thumb_block = (
                f'<div class="sk-ep-thumb"><div class="sk-no-video"><strong>Pre-pub</strong></div>'
                f'<span class="sk-ep-badge">{esc(e.code_tag)}</span></div>'
            )
        actions = archive_links(e.folder, f"https://youtu.be/{e.video}", e.published, e.readme) if e.video else ""
        ep_cards.append(
            '<article class="sk-archive-item">'
            f'<a class="sk-ep-card" href="/{esc(e.folder)}/">'
            f"{thumb_block}"
            f'<div class="sk-ep-body"><h3>{esc(e.title)}</h3>'
            f"<p>{esc(e.description[:185])}{'…' if len(e.description) > 185 else ''}</p>"
            f'<div class="sk-ep-lamps">{"".join(lamps)}</div></div></a>{actions}</article>'
        )

    lab_cards: list[str] = []
    for e in experiments:
        href = f"/{esc(e.folder)}/#lab" if e.kind == "episode" else f"/{esc(e.folder)}/"
        badge = f"{e.code_tag} · {len(e.lab_files)} FILES" if e.lab_files else "STANDALONE EXPERIMENT"
        lab_cards.append(
            f'<a class="sk-lab-card" href="{href}">'
            f'<span class="sk-sec-meta">{esc(badge)}</span>'
            f"<h3>{esc(e.title)}</h3>"
            f"<p>{esc(e.description[:175])}{'…' if len(e.description) > 175 else ''}</p></a>"
        )

    stage_body = f"""<section class="sk-panel sk-corners">
  <div class="sk-hero">
    <div class="sk-hero-copy">
      <p class="sk-kicker">Latest Transmission · {esc(featured.code_tag)}</p>
      <h2 class="sk-hero-title">Questions worth <em>checking</em>.</h2>
      <p>AI Data Slate audits the big claims in AI, cryptography, and maths — compiling the Lean proofs, running the replicate matrices, and reading the primary fine print. Every dispatch ships with a searchable transcript, cited sources, and the exact code we ran.</p>
      <div class="sk-actions">
        <a class="sk-btn" href="/{esc(featured.folder)}/">Open {esc(featured.code_tag)} Slate →</a>
        <a class="sk-btn-ghost" href="#archive">Browse all {len(episodes)} episodes</a>
        {shorts_link}
        <a class="sk-btn-ghost" href="/lens/#attention">Open Slate Lens</a>
        <a class="sk-btn-ghost" href="/voidhold/">Play VOIDHOLD →</a>
      </div>
    </div>
    {embed(featured.video, featured.title, featured.code_tag + ' LIVE TRANSMISSION')}
  </div>
  <div class="sk-cast" aria-label="Show Hosts">
    <div class="sk-host">
      <div class="sk-host-portrait"><img src="/assets/art/ferrum-bust.webp" alt="Adept Ferrum Vox" width="72" height="72"></div>
      <div>
        <div class="sk-host-name">Adept Ferrum Vox</div>
        <div class="sk-host-role">Archivist · Primary Presenter</div>
        <div class="sk-host-bio">Reads the policy PDFs, walks the benchmarks, and holds the cogitator line.</div>
      </div>
    </div>
    <div class="sk-host">
      <div class="sk-host-portrait"><img src="/assets/art/skull-ix-bust.webp" alt="Os Capitis IX" width="72" height="72"></div>
      <div>
        <div class="sk-host-name">Os Capitis IX</div>
        <div class="sk-host-role">Cyber-Skull · Receipts &amp; Audits</div>
        <div class="sk-host-bio">Brings the raw terminal logs, catches the loopholes, and keeps the verdict honest.</div>
      </div>
    </div>
  </div>
</section>

<div class="sk-tracery" aria-hidden="true"></div>

<section class="sk-panel sk-corners" id="archive">
  <div class="sk-sec-head"><h2>Full episodes</h2><span class="sk-sec-meta">{len(episodes)} dispatches · newest first</span></div>
  <div class="sk-grid">{''.join(ep_cards)}</div>
</section>

{extras}
<section class="sk-panel sk-corners" id="labs">
  <div class="sk-sec-head"><h2>Runnable Labs &amp; Receipts</h2><span class="sk-sec-meta">Reproduce the runs locally</span></div>
  <div class="sk-prose">
    <h3>Slate Lens · Inside a small transformer</h3>
    <p>One head gives 42 almost all its attention. Why does the model still get 17 + 42 wrong? Change the inputs, mute a head and replay the training run in your browser.</p>
    <div class="sk-actions">
      <a class="sk-btn" href="/lens/#attention">Try the experiment →</a>
      <a class="sk-btn-ghost" href="/lens/#training">Replay training</a>
      <a class="sk-btn-ghost" href="/lens/#tokenizer">Build a tokenizer</a>
    </div>
  </div>
  <div class="sk-grid">{''.join(lab_cards)}</div>
</section>

{add_ons}
<aside class="sk-writ" aria-label="About the Reliquary">
  <div class="sk-writ-head">
    <span class="sk-writ-kicker">The Reliquary Charter · Synthetic Hosts, Real Receipts</span>
    <span class="sk-writ-stamp">SLATE KIT</span>
  </div>
  <p>Every episode page is built automatically from the public <a href="{REPO_URL}">AI-Data-Slate/episodes</a> repository — no paywalls, no hidden prompts, and no synthetic logs. Subscribe on <a href="{CHANNEL_URL}">YouTube (@AIDataSlate)</a>, clone the lab scripts on <a href="{REPO_URL}">GitHub</a>, listen to the <a href="/podcast/">podcast</a>, or follow the <a href="/feed.xml">Atom feed</a>.</p>
  <div class="sk-writ-seal" aria-hidden="true">
    <img src="/assets/art/seal_blank_512.webp" alt="" width="58" height="58">
    <span>SOURCE<br>CITED</span>
  </div>
</aside>"""

    return page(
        title="Episodes, transcripts & reproducible labs",
        description="AI Data Slate: episode archive with YouTube embeds, full transcripts, cited sources and runnable labs.",
        station_numeral="I",
        station_title="The Episode Reliquary",
        station_sub="Every AI Data Slate dispatch — video, timestamps, primary citations, searchable transcript, and runnable lab receipts.",
        station_crumb="STATION I · PUBLIC ARCHIVE · UPDATED FROM GITHUB",
        seal_lines=("RECEIPTS", "SEALED"),
        stage_body=stage_body,
        stats=stats,
        active_nav="archive",
    )


def atom_feed(entries: list[Entry]) -> str:
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    parts = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom"><title>AI Data Slate</title>',
        "<subtitle>Episodes, transcripts and reproducible labs</subtitle>",
        f'<link href="{SITE_URL}/" rel="alternate"/>',
        f'<link href="{SITE_URL}/feed.xml" rel="self"/>',
        f"<id>{SITE_URL}/</id><updated>{now}</updated>",
        "<author><name>AI Data Slate</name></author>",
    ]
    for e in entries:
        updated = f"{e.published}T00:00:00Z" if e.published else now
        content = esc(e.description + (" " + e.transcript[:2000] if e.transcript else ""))
        parts.append(
            f"<entry><title>{esc(e.title)}</title><link href=\"{esc(e.url)}\" rel=\"alternate\"/>"
            f"<id>{esc(e.url)}</id><updated>{updated}</updated>"
            f"<summary>{esc(e.description)}</summary><content type=\"text\">{content}</content></entry>"
        )
    parts.append("</feed>")
    return "\n".join(parts)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--episodes-dir", required=True, type=Path)
    parser.add_argument("--out", default="_site", type=Path)
    args = parser.parse_args()
    root = args.episodes_dir.resolve()
    out = args.out.resolve()
    if out.exists():
        shutil.rmtree(out)
    assets_out = out / "assets"
    shutil.copytree(STATIC_DIR, assets_out)
    podcast = STATIC_DIR.parent / "podcast"
    (out / "podcast").mkdir()
    for name in ("index.html", "feed.xml", "cover.jpg", "ep20.mp3"):
        shutil.copyfile(podcast / name, out / "podcast" / name)
    lens.publish(out)
    # Only the standalone release. Keep the game out of the site's navigation scripts.
    game_out = out / "voidhold"
    game_out.mkdir()
    shutil.copyfile(Path(__file__).resolve().parent / "voidhold" / "index.html", game_out / "index.html")

    paths = sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith("."))
    entries = [parse_entry(p, root) for p in paths if re.match(r"^ep\d{2}-", p.name) or p.name == "cracking-rsa"]
    entries.sort(key=lambda e: (e.kind != "episode", e.folder), reverse=True)
    if not entries:
        raise SystemExit("No episode folders found — refusing to publish an empty site")

    episodes = [e for e in entries if e.kind == "episode"]
    lab_count = 1 + sum(1 for e in entries if e.kind == "experiment" or e.has_lab)  # plus Slate Lens
    latest_tag = episodes[0].code_tag if episodes else "LAB"
    stats = (len(episodes), lab_count, latest_tag)

    (out / "index.html").write_text(home_page(entries, stats, extra_archive(root), hermes_extras(root, assets_out)), encoding="utf-8")
    (out / "feed.xml").write_text(atom_feed(entries), encoding="utf-8")
    for entry in entries:
        dest = out / entry.folder
        dest.mkdir(parents=True, exist_ok=True)
        (dest / "index.html").write_text(post_page(entry, stats), encoding="utf-8")
    print(f"Built {len(entries)} pages + feed + Slate Kit assets at {out}")


if __name__ == "__main__":
    main()
