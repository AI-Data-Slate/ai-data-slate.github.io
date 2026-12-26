"""Release checks for the generated lesson, not just the data files."""

import hashlib
import json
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


def check_lens(site: Path, errors: list[str]) -> None:
    import build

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
