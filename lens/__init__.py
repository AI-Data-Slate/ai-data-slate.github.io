"""Static Slate Lens bundle: no framework, external services or model downloads at build time."""

import base64
import hashlib
import json
import shutil
from pathlib import Path

HERE = Path(__file__).resolve().parent
LESSONS = {
    "attention": "Attention",
    "layers": "Layers",
    "training": "Training",
    "weights": "Weights",
    "geometry": "Embeddings",
    "tokenizer": "Tokenizer",
    "position": "Position",
    "sampling": "Sampling",
    "lora": "LoRA",
    "memory": "KV cache",
    "quantization": "Precision",
    "routing": "Experts",
}


def publish(out):
    root = out / "lens"
    root.mkdir()
    data = HERE / "data"
    raw = (data / "readings.json").read_bytes()
    log = json.loads(raw)
    (root / "readings.json").write_bytes(raw)
    weights = {}
    for step in ("275", "1500"):
        name = f"{step}.f32"
        binary = (data / name).read_bytes()
        if hashlib.sha256(binary).hexdigest() != log["sha256"][step]:
            raise ValueError(f"Checkpoint {step} does not match the readings")
        weights[step] = base64.b64encode(binary).decode("ascii")
        shutil.copyfile(data / name, root / name)
    nav = "".join(
        f'<a class="lesson" href="#{slug}">{name}</a>' for slug, name in LESSONS.items()
    )
    js = "\n".join(
        (HERE / f"{name}.js").read_text(encoding="utf-8")
        for name in (
            "forward",
            "experiments",
            "ui",
            "extra",
            "rotary",
            "extension",
            "controls",
        )
    )
    template = (HERE / "index.html").read_text(encoding="utf-8")
    template = template.replace("@@NAV@@", nav).replace("@@CODE@@", js)
    template = template.replace(
        "@@STYLE@@", (HERE / "style.css").read_text(encoding="utf-8")
    )
    template = template.replace("@@DIGEST@@", hashlib.sha256(raw).hexdigest())
    template = template.replace("@@LOG@@", raw.decode().strip().replace("<", r"\u003c"))
    for offline, filename in [(False, "index.html"), (True, "Slate-Lens.html")]:
        link = '<a href="Slate-Lens.html" download>Download offline lab</a>'
        page = template.replace("@@DOWNLOAD@@", "Offline edition" if offline else link)
        page = page.replace(
            "@@HOME@@", "https://ai-data-slate.github.io/" if offline else "/"
        )
        page = page.replace("@@WEIGHTS@@", json.dumps(weights if offline else {}))
        (root / filename).write_text(page, encoding="utf-8")
