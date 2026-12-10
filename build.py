#!/usr/bin/env python3
"""Build the AI Data Slate static site from the episodes repository.

Zero third-party dependencies. Run from the site repo root:

    python3 build.py --episodes-dir ../episodes --out _site

The content repository is the single source of truth: every directory matching
epNN-* (and opt-in standalone experiments) is turned into a post.
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import os
import re
import shutil
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import quote

SITE_URL = "https://ai-data-slate.github.io"
REPO_URL = "https://github.com/AI-Data-Slate/episodes"
CHANNEL_URL = "https://www.youtube.com/@AIDataSlate"
YOUTUBE_ID = re.compile(
    r"(?:youtu\.be/|youtube\.com/(?:watch\?v=|shorts/|embed/))([A-Za-z0-9_-]{11})"
)
CHAPTER = re.compile(r"^[-*]?\s*`?(\d{1,2}):(\d{2})(?::(\d{2}))?`?\s+(.+?)\s*$")
TIMESTAMP = re.compile(r"^##\s+\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s*(.+?)\s*$")


def esc(text: str) -> str:
    return html.escape(text, quote=True)


def video_ids(text: str) -> list[str]:
    seen: list[str] = []
    for match in YOUTUBE_ID.finditer(text):
        if match.group(1) not in seen:
            seen.append(match.group(1))
    return seen


def seconds(h: str, m: str, s: str | None) -> int:
    return int(h or 0) * 3600 + int(m) * 60 + int(s or 0)


def slug_title(line: str, fallback: str) -> str:
    line = line.strip().lstrip("#").strip()
    return line or fallback


def first_paragraph(text: str) -> str:
    started = False
    lines: list[str] = []
    for line in text.splitlines():
        stripped = line.strip()
        if not started:
            if stripped and not stripped.startswith(("#", "Video:", "|", "```", "-", "*")):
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
    text = esc(text)

    def link(match: re.Match[str]) -> str:
        href = match.group(2)
        if base and not re.match(r"^[a-z]+:", href) and not href.startswith("/"):
            href = base + href.lstrip("./")
        return f'<a href="{href}">{match.group(1)}</a>'

    text = re.sub(r"\[([^\]]+)\]\(([^)]+)\)", link, text)
    text = re.sub(r"`([^`]+)`", r"<code>\1</code>", text)
    text = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", text)
    text = re.sub(r"\*([^*]+)\*", r"<em>\1</em>", text)
    urls = re.compile(r"(?<![\"'>=])(https?://[^\s<>()]+)")
    return urls.sub(lambda m: f'<a href="{m.group(1)}">{m.group(1)}</a>', text)


def markdown_body(text: str, base: str = "") -> str:
    """Small, safe subset of Markdown suitable for README/RESULTS sections."""
    out: list[str] = []
    in_list = False
    in_code = False
    for raw in text.splitlines():
        line = raw.rstrip()
        if line.strip().startswith("```"):
            if in_code:
                out.append("</code></pre>")
                in_code = False
            else:
                if in_list:
                    out.append("</ul>")
                    in_list = False
                out.append("<pre><code>" + esc(line.strip()[3:]))
                in_code = True
            continue
        if in_code:
            out.append(esc(line))
            continue
        if not line.strip():
            if in_list:
                out.append("</ul>")
                in_list = False
            continue
        heading = re.match(r"^(#{2,5})\s+(.*)$", line)
        if heading:
            if in_list:
                out.append("</ul>")
                in_list = False
            level = min(len(heading.group(1)), 4)
            out.append(f"<h{level}>{inline_md(heading.group(2), base)}</h{level}>")
            continue
        item = re.match(r"^[-*]\s+(.*)$", line)
        if item:
            if not in_list:
                out.append("<ul>")
                in_list = True
            out.append(f"<li>{inline_md(item.group(1), base)}</li>")
            continue
        if in_list:
            out.append("</ul>")
            in_list = False
        out.append(f"<p>{inline_md(line.strip(), base)}</p>")
    if in_list:
        out.append("</ul>")
    if in_code:
        out.append("</code></pre>")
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
        return f"https://i.ytimg.com/vi/{self.video}/hqdefault.jpg" if self.video else ""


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
    published = "2026-12-09"
    return Entry(
        folder=path.name, title=title, description=description, video=video,
        readme=readme, transcript=transcript, chapters=chapters,
        sources=section(readme, "Sources"), disclosure=section(readme, "Disclosure"),
        lab_readme=lab_readme, lab_results=lab_results, lab_files=lab_files,
        kind=kind, published=published,
    )


def page(title: str, description: str, body: str, url: str = "", image: str = "", extra_head: str = "") -> str:
    canonical = url or SITE_URL + "/"
    og_image = f'<meta property="og:image" content="{esc(image)}">' if image else ""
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
<link rel="alternate" type="application/atom+xml" title="AI Data Slate feed" href="/feed.xml">
<link rel="stylesheet" href="/assets/style.css">
{extra_head}
</head>
<body>
<header class="topbar"><a class="brand" href="/">AI DATA SLATE <span>reliquary</span></a>
<nav><a href="/#archive">Archive</a><a href="/#labs">Labs</a><a href="{CHANNEL_URL}">YouTube</a><a href="{REPO_URL}">GitHub</a><a href="/feed.xml">Feed</a></nav></header>
<main>{body}</main>
<footer><p>AI Data Slate · synthetic hosts, real receipts · <a href="{CHANNEL_URL}">@AIDataSlate</a> · <a href="{REPO_URL}">source</a></p></footer>
</body>
</html>"""


def embed(video: str, title: str, label: str = "Video") -> str:
    if not video:
        return '<div class="no-video"><strong>Pre-publication slate.</strong> No video linked yet — the page will light up when the YouTube URL lands in the folder README.</div>'
    return f"""<div class="player">
<iframe src="https://www.youtube-nocookie.com/embed/{esc(video)}" title="{esc(title)} — {label}" loading="lazy" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen></iframe>
<p><a class="watch" href="https://youtu.be/{esc(video)}">Watch on YouTube ↗</a></p>
</div>"""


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
            anchor = f't-{seconds(h, m, s)}'
            stamp = f"{h}:{m}" + (f":{s}" if s else "")
            out.append(f'<h3 id="{anchor}" data-time="{seconds(h, m, s)}">{esc(label)} <small>[{esc(stamp)}]</small></h3>')
            continue
        cue = re.match(r"^\*\*\[(\d{1,2}):(\d{2})(?::(\d{2}))?\]\s+(.+?):\*\*\s*(.*)$", line)
        if cue:
            h, m, s, speaker, words = cue.groups()
            out.append(f'<p class="cue"><span class="stamp" data-time="{seconds(h, m, s)}">[{h}:{m}{(":" + s) if s else ""}]</span> <strong>{esc(speaker)}:</strong> {esc(words)}</p>')
            continue
        if line.startswith("##"):
            out.append(f"<h3>{esc(line.lstrip('#').strip())}</h3>")
        elif line.startswith("Generated from"):
            continue
        elif line:
            out.append(f"<p>{esc(line)}</p>")
    return "\n".join(out)


def post_page(entry: Entry) -> str:
    chapters_html = ""
    if entry.chapters:
        links = "".join(
            f'<li><a href="{c.url(entry.video)}"><span>{esc(c.timestamp)}</span> {esc(c.label)}</a></li>'
            if entry.video else f"<li><span>{esc(c.timestamp)}</span> {esc(c.label)}</li>"
            for c in entry.chapters
        )
        chapters_html = f'<section class="card"><h2>Chapters</h2><ol class="chapters">{links}</ol></section>'

    base = f"{REPO_URL}/blob/main/{entry.folder}/"
    lab_html = ""
    if entry.lab_files or entry.lab_readme or entry.lab_results:
        files = "".join(
            f'<li><a href="{REPO_URL}/blob/main/{quote(f)}">{esc(Path(f).name)}</a></li>'
            for f in entry.lab_files
        )
        lab_html = (
            '<section class="card" id="lab"><h2>Reproducible lab</h2>'
            + (markdown_body(entry.lab_readme, base + "lab/") if entry.lab_readme else "")
            + (f"<h3>Results</h3>{markdown_body(entry.lab_results, base + 'lab/')}" if entry.lab_results else "")
            + (f"<h3>Files</h3><ul>{files}</ul>" if files else "")
            + "</section>"
        )

    sources_html = f'<section class="card"><h2>Sources</h2>{markdown_body(entry.sources, base)}</section>' if entry.sources else ""
    disclosure_html = f'<aside class="disclosure"><strong>Disclosure.</strong>{markdown_body(entry.disclosure)}</aside>' if entry.disclosure else ""
    transcript_section = (
        '<section class="transcript-wrap"><div class="transcript-head">'
        '<h2>Full transcript</h2><label><input id="transcript-search" type="search" placeholder="Search this transcript…" aria-label="Search transcript"></label>'
        '</div><details open><summary>Show / hide the full timestamped transcript</summary>'
        f'<div class="transcript" id="transcript">{transcript_html(entry.transcript)}</div></details></section>'
    )
    body = f"""<article class="post">
<p class="eyebrow"><a href="/">← all episodes</a> · {esc(entry.kind)} · {esc(entry.published)}</p>
<h1>{esc(entry.title)}</h1>
<p class="lede">{esc(entry.description)}</p>
{embed(entry.video, entry.title)}
{chapters_html}
<section class="card"><h2>About this episode</h2>{markdown_body(section(entry.readme, "Summary") or entry.description, base)}</section>
{lab_html}
{sources_html}
{disclosure_html}
{transcript_section}
</article>"""
    return page(entry.title, entry.description, body, entry.url, entry.thumb,
                '<script src="/assets/transcript.js" defer></script>')


def home_page(entries: list[Entry]) -> str:
    episodes = [e for e in entries if e.kind == "episode"]
    experiments = [e for e in entries if e.kind == "experiment"]
    featured = episodes[0] if episodes else entries[0]
    cards = "".join(
        f"""<a class="card episode" href="/{esc(e.folder)}/">
<img loading="lazy" src="{esc(e.thumb)}" alt="" width="480" height="360">
<div><span class="tag">{esc(e.folder.split('-')[0].upper())}</span><h3>{esc(e.title)}</h3><p>{esc(e.description[:190])}</p></div></a>"""
        if e.video else
        f"""<a class="card episode" href="/{esc(e.folder)}/">
<div class="pending">Video pending</div><div><span class="tag">{esc(e.folder.split('-')[0].upper())}</span><h3>{esc(e.title)}</h3><p>{esc(e.description[:190])}</p></div></a>"""
        for e in episodes
    )
    lab_cards = "".join(
        f'<a class="card lab" href="/{esc(e.folder)}/"><h3>{esc(e.title)}</h3><p>{esc(e.description[:170])}</p></a>'
        for e in experiments
    )
    body = f"""<section class="hero">
<div class="hero-copy"><p class="eyebrow">Episode archive · transcripts · receipts</p>
<h1>Questions worth <em>checking</em>.</h1>
<p>AI Data Slate is a small show about big claims — model benchmarks, cryptography panics, maths that may or may not be solved. Every episode ships with a full transcript, cited sources and the code we actually ran.</p>
<p><a class="button" href="/{esc(featured.folder)}/">Read the latest slate →</a> <a class="quiet-link" href="#archive">Browse all {len(episodes)}</a></p></div>
{embed(featured.video, featured.title, "Latest episode")}
</section>
<section id="archive"><h2>The archive <small>newest first</small></h2><div class="grid">{cards}</div></section>
<section id="labs"><h2>Runnable experiments <small>take the receipts home</small></h2><div class="grid labs">{lab_cards}</div></section>
<section class="card channels"><h2>Find us elsewhere</h2><p><a href="{CHANNEL_URL}">@AIDataSlate on YouTube</a> · <a href="{REPO_URL}">Source repository on GitHub</a> · <a href="/feed.xml">Atom feed</a></p></section>"""
    return page("Episodes, transcripts & reproducible labs", "AI Data Slate: episode archive with YouTube embeds, full transcripts, cited sources and runnable labs.", body)


def atom_feed(entries: list[Entry]) -> str:
    now = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    parts = [
        '<?xml version="1.0" encoding="utf-8"?>',
        f'<feed xmlns="http://www.w3.org/2005/Atom"><title>AI Data Slate</title>',
        f'<subtitle>Episodes, transcripts and reproducible labs</subtitle>',
        f'<link href="{SITE_URL}/" rel="alternate"/>',
        f'<link href="{SITE_URL}/feed.xml" rel="self"/>',
        f'<id>{SITE_URL}/</id><updated>{now}</updated>',
        '<author><name>AI Data Slate</name></author>',
    ]
    for e in entries:
        content = esc(e.description + (" " + e.transcript[:2000] if e.transcript else ""))
        parts.append(
            f'<entry><title>{esc(e.title)}</title><link href="{esc(e.url)}" rel="alternate"/>'
            f'<id>{esc(e.url)}</id><updated>{e.published}T00:00:00Z</updated>'
            f'<summary>{esc(e.description)}</summary><content type="text">{content}</content></entry>'
        )
    parts.append("</feed>")
    return "\n".join(parts)


CSS = r"""/* AI Data Slate reliquary — dark slate, amber circuitry */
:root{--ink:#070c12;--slate:#101b25;--panel:#142330;--line:#273d4d;--text:#dce8ef;--muted:#90aab9;--amber:#e8b04b;--cyan:#69d6cc;--red:#e56f6a}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:var(--ink);color:var(--text);font:16px/1.65 system-ui,-apple-system,"Segoe UI",sans-serif;background-image:radial-gradient(900px 500px at 85% -10%,#18344555,transparent),linear-gradient(180deg,#070c12,#09121a 60%,#070c12)}
a{color:var(--cyan);text-underline-offset:3px}
a:hover{color:var(--amber)}
h1,h2,h3{line-height:1.2;letter-spacing:-.02em}
h1{font-size:clamp(2rem,5vw,3.5rem);margin:.4em 0}h2{font-size:clamp(1.35rem,3vw,2rem);margin:0 0 .7em}h2 small{font-size:.5em;color:var(--muted);font-weight:400;letter-spacing:0}
.topbar{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;justify-content:space-between;padding:1rem clamp(1rem,4vw,3rem);border-bottom:1px solid var(--line);position:sticky;top:0;background:#070c12ee;backdrop-filter:blur(10px);z-index:5}
.brand{font-weight:800;letter-spacing:.14em;color:var(--text)!important;text-decoration:none}.brand span{color:var(--amber);font-weight:400;font-size:.7em;letter-spacing:.2em}
.topbar nav{display:flex;gap:1.1rem;flex-wrap:wrap;font-size:.9rem}.topbar nav a{text-decoration:none;color:var(--muted)}.topbar nav a:hover{color:var(--amber)}
main{max-width:1100px;margin:0 auto;padding:clamp(1rem,4vw,3rem)}
.hero{display:grid;grid-template-columns:1.05fr 1fr;gap:2rem;align-items:center;padding:2rem 0 4rem;border-bottom:1px solid var(--line)}
.eyebrow{text-transform:uppercase;letter-spacing:.18em;font-size:.75rem;color:var(--amber);font-weight:700}
.hero-copy p{color:var(--muted)}.hero-copy h1 em{color:var(--amber);font-style:normal}
.button{display:inline-block;padding:.7rem 1.15rem;border:1px solid var(--amber);border-radius:4px;color:var(--amber);text-decoration:none;font-weight:700}.button:hover{background:var(--amber);color:var(--ink)}
.quiet-link{margin-left:.8rem;color:var(--muted)}
.player{background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:.5rem;box-shadow:0 24px 60px #0008}
.player iframe{display:block;width:100%;aspect-ratio:16/9;border:0;border-radius:4px;background:#000}
.player .watch{display:block;font-size:.85rem;padding:.4rem;text-align:right}
.no-video{aspect-ratio:16/9;background:repeating-linear-gradient(135deg,#142330,#142330 18px,#101b25 18px,#101b25 36px);border-radius:6px;display:grid;place-items:center;text-align:center;color:var(--muted);padding:2rem}
section{padding:3rem 0}.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:1.1rem}
.card{background:var(--slate);border:1px solid var(--line);border-radius:8px;padding:1.2rem;box-shadow:0 8px 30px #0004}
.card p{color:var(--muted);font-size:.92rem}.card h3{margin:.4rem 0;font-size:1.1rem}
.episode{display:grid;grid-template-columns:150px 1fr;gap:1rem;text-decoration:none;color:var(--text);padding:0;overflow:hidden;transition:transform .15s,border-color .15s}
.episode:hover{transform:translateY(-3px);border-color:var(--amber);color:var(--text)}
.episode img{width:100%;height:100%;object-fit:cover;display:block}.episode>div{padding:1rem 1rem 1rem 0}
.pending{background:repeating-linear-gradient(135deg,#142330,#142330 14px,#101b25 14px,#101b25 28px);min-height:110px;display:grid;place-items:center;color:var(--muted);font-size:.8rem}
.tag{font-size:.7rem;letter-spacing:.15em;color:var(--amber);font-weight:700}
.grid.labs{grid-template-columns:repeat(auto-fill,minmax(320px,1fr))}
.post{max-width:900px;margin:0 auto}.post>h1{border-bottom:1px solid var(--line);padding-bottom:.6rem}
.post .lede{font-size:1.15rem;color:var(--text)}
.post section.card{margin:1.5rem 0}
.chapters{list-style:none;padding:0;counter-reset:ch}.chapters li{counter-increment:ch;padding:.4rem 0;border-bottom:1px dotted var(--line)}.chapters li:before{content:counter(ch) ". ";color:var(--amber)}.chapters span{color:var(--muted);font-variant-numeric:tabular-nums;margin-right:.5rem}
.disclosure{border-left:3px solid var(--amber);background:#e8b04b12;padding:.9rem 1.2rem;color:var(--muted);font-size:.9rem}
.transcript-wrap{margin:2rem 0;border-top:1px solid var(--line);padding-top:1rem}
.transcript-head{display:flex;flex-wrap:wrap;gap:1rem;align-items:center;justify-content:space-between}
.transcript-head input{background:var(--slate);border:1px solid var(--line);color:var(--text);border-radius:4px;padding:.5rem .8rem;min-width:240px}
details summary{cursor:pointer;color:var(--amber);padding:.6rem 0}
.transcript{max-height:620px;overflow:auto;background:#080f16;border:1px solid var(--line);border-radius:6px;padding:1rem 1.4rem;scrollbar-color:var(--line) transparent}
.transcript h3{color:var(--amber);margin-top:1.8rem;font-size:1.1rem;border-bottom:1px solid var(--line);padding-bottom:.3rem;scroll-margin-top:5rem}
.transcript h3 small{color:var(--muted)}
.cue{margin:.55rem 0;font-size:.94rem}.stamp{color:var(--cyan);font-variant-numeric:tabular-nums;font-size:.85rem}
.cue[hidden]{display:none}
footer{border-top:1px solid var(--line);color:var(--muted);font-size:.85rem;padding:2rem clamp(1rem,4vw,3rem);text-align:center}
@media(max-width:760px){.hero{grid-template-columns:1fr;padding:1rem 0 2rem}.topbar{position:static}.episode{grid-template-columns:1fr}.episode img{height:170px}.episode>div{padding:1rem}.transcript{padding:.7rem;max-height:70vh}.hero-copy .eyebrow{font-size:.68rem}.hero-copy .button,.hero-copy .quiet-link{display:block;margin:.5rem 0 0;width:max-content;max-width:100%}}
@media(prefers-reduced-motion:reduce){*{transition:none!important;scroll-behavior:auto!important}}
"""


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--episodes-dir", required=True, type=Path)
    parser.add_argument("--out", default="_site", type=Path)
    args = parser.parse_args()
    root = args.episodes_dir.resolve()
    out = args.out.resolve()
    if out.exists():
        shutil.rmtree(out)
    (out / "assets").mkdir(parents=True)

    paths = sorted(p for p in root.iterdir() if p.is_dir() and not p.name.startswith("."))
    entries = [parse_entry(p, root) for p in paths if re.match(r"^ep\d{2}-", p.name) or p.name == "cracking-rsa"]
    entries.sort(key=lambda e: (e.kind != "episode", e.folder), reverse=True)
    if not entries:
        raise SystemExit("No episode folders found — refusing to publish an empty site")

    (out / "index.html").write_text(home_page(entries), encoding="utf-8")
    (out / "feed.xml").write_text(atom_feed(entries), encoding="utf-8")
    for entry in entries:
        dest = out / entry.folder
        dest.mkdir(parents=True, exist_ok=True)
        (dest / "index.html").write_text(post_page(entry), encoding="utf-8")
    (out / "assets" / "style.css").write_text(CSS, encoding="utf-8")
    (out / "assets" / "transcript.js").write_text(
        'document.getElementById("transcript-search")?.addEventListener("input",(e)=>{'
        'const q=e.target.value.trim().toLowerCase();'
        'document.querySelectorAll(".transcript .cue").forEach((el)=>{'
        'el.hidden=!!q&&!el.textContent.toLowerCase().includes(q);});});',
        encoding="utf-8",
    )
    print(f"Built {len(entries)} pages + feed at {out}")


if __name__ == "__main__":
    main()
