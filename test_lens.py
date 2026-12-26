"""Release checks for the generated lesson, not just the data files."""

import hashlib
import json
import tempfile
from pathlib import Path

ROUTES = [
    "attention",
    "layers",
    "training",
    "weights",
    "geometry",
    "tokenizer",
    "position",
    "sampling",
    "lora",
    "memory",
    "quantization",
    "routing",
]


def check_metadata(errors: list[str]) -> None:
    """``Slate Lens:`` is release metadata: never synopsis text, never read from examples."""
    import build

    # A lesson the homepage does not link by itself.
    link = "Slate Lens: https://ai-data-slate.github.io/lens/#memory"
    action = 'href="/lens/#memory"'
    head = "# Demo\n\nVideo: https://youtu.be/abcdefghijk\n\nPublished: 2026-12-01\n"
    for readme in [
        f"{head}\n{link}\n\nThe synopsis.\n",
        f"{head}{link}\nThe synopsis.\n",
        f"{head}\nThe synopsis.\n{link}\n",
    ]:
        if build.first_paragraph(readme) != "The synopsis.":
            errors.append(f"Lesson metadata leaked into the description: {readme!r}")
        if action not in build.lens_link(readme):
            errors.append(f"Lesson metadata not found: {readme!r}")
    for fence in ("```", "~~~", "````"):
        example = f"{fence}text\n```\n{link}-typo\n{fence}\n" if fence == "````" else f"{fence}text\n{link}\n{fence}\n"
        try:
            if build.lens_link(f"{head}\n{example}"):
                errors.append(f"A {fence} example became a lesson link")
            if action not in build.lens_link(f"{head}{link}\n\n{example}"):
                errors.append(f"Lesson metadata lost beside a {fence} example")
        except ValueError:
            errors.append(f"A {fence} example was validated as metadata")
    prose = f"{head}\nThe synopsis.\n\n## Related\n\nSlate Lens: our companion lab.\n"
    try:
        if build.lens_link(prose) or build.lens_link(f"{head}\n## Related\n\n{link}\n"):
            errors.append("Text below the release metadata became a lesson link")
    except ValueError:
        errors.append("Ordinary section text was validated as metadata")

    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / "ep99-demo"
        folder.mkdir()
        for video in ("https://youtu.be/abcdefghijk", ""):
            (folder / "README.md").write_text(
                f"# Demo\n\nVideo: {video}\n\n{link}\n\nThe synopsis.\n", encoding="utf-8"
            )
            entry = build.parse_entry(folder, Path(tmp))
            stats = (1, 1, "EP99")
            if entry.description != "The synopsis.":
                errors.append(f"Wrong episode description: {entry.description!r}")
            if "Slate Lens: https" in build.atom_feed([entry]):
                errors.append("Lesson metadata leaked into the Atom feed")
            for name, page in [
                ("episode page", build.post_page(entry, stats)),
                ("archive card", build.home_page([entry], stats, "")),
            ]:
                if (action in page) != bool(video):
                    errors.append(f"Lesson action on the {name} must follow the video (video={video!r})")


def check_lens(site: Path, errors: list[str]) -> None:
    import build

    check_metadata(errors)

    link = "Slate Lens: https://ai-data-slate.github.io/lens/#tokenizer"
    if not hasattr(build, "lens_link"):
        errors.append("No lesson link handler in archive")
    else:
        if 'href="/lens/#tokenizer"' not in build.lens_link("# Demo\n" + link + "\n"):
            errors.append("The matching experiment was not linked")
        if build.lens_link("A plain episode"):
            errors.append("A lesson link was added to an unrelated episode")
        for bad in [link + "-typo", link + "\n" + link]:
            try:
                build.lens_link(bad)
            except ValueError:
                continue
            errors.append("Bad or duplicate lesson metadata accepted")
    # Exercise the real archive renderer, not just the metadata regex.
    actions = build.archive_links("test", "https://example.org/", "", link)
    if 'href="/lens/#tokenizer"' not in actions:
        errors.append("The video archive card lost its experiment")
    home = (site / "index.html").read_text()
    root = site / "lens"
    if 'href="/lens/#attention"' not in home or not (root / "index.html").is_file():
        errors.append("No link from the home page to a working Slate Lens")
        return
    online = (root / "index.html").read_text()
    offline = (root / "Slate-Lens.html").read_text()
    for route in ROUTES:
        for page in [online, offline]:
            if f'href="#{route}"' not in page:
                errors.append(f"Missing lesson link: {route}")
    if "download" not in online or "Slate-Lens.html" not in online:
        errors.append("No offline copy offered")
    if len(online) > 500_000 or len(offline) < 10_000_000:
        errors.append(
            "The live shell should defer weights; the portable copy must embed both"
        )
    for name, sha in [
        ("275", "7c8fea5eefa0332e9da198d7335842b060cd3f4068aaf5ae26502ffa5a89e6d2"),
        ("1500", "ad7e6fc72d8d2be5235f85b1c647dc6c6044ba0a9aec0a24aedff17c36f49f84"),
    ]:
        raw = (root / f"{name}.f32").read_bytes()
        if len(raw) != 997440 * 4 or hashlib.sha256(raw).hexdigest() != sha:
            errors.append(f"Unexpected FP32 checkpoint: {name}")
    for page in [online, offline]:
        if "@@" in page or "127.0.0.1" in page or "/home/" in page:
            errors.append("Unresolved template or local route in Lens")
    rows = json.loads((root / "readings.json").read_bytes())["steps"]
    winners = [s["step"] for s in rows if s["probe_pred_token"] == 59]
    if len(rows) != 93 or not winners or winners[0] != 550:
        errors.append("Training log no longer matches lesson")
    if {p.name for p in root.iterdir()} != {
        "index.html",
        "Slate-Lens.html",
        "readings.json",
        "275.f32",
        "1500.f32",
    }:
        errors.append("Unexpected contents of public lab")
