"""Rebuild the mathematics-only data for Slate Lens. No corpus or model downloads.

Reference: Python 3.13, CPU torch 2.16.0, numpy 2.5.5. Training may diverge on
other hardware. A different run needs its own readings, film and test pins.
"""

import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np
import torch
from torch.nn import functional as F

SEED = 42
RATE = 0.001
BETAS = (0.9, 0.98)
REGISTERS = [
    ("tok_emb.weight", (17, 0)),
    ("blocks.0.attn.W_Q.weight", (0, 0)),
    ("blocks.0.attn.W_K.weight", (0, 0)),
    ("blocks.1.mlp.W_down.weight", (0, 0)),
]


def init():
    sizes = {"tok_emb.weight": (99, 192)}
    for block in range(2):
        prefix = f"blocks.{block}."
        sizes[prefix + "attn_norm.weight"] = (192,)
        for part in "QKVO":
            sizes[prefix + f"attn.W_{part}.weight"] = (192, 192)
        sizes[prefix + "mlp_norm.weight"] = (192,)
        for part in ["gate", "up", "down"]:
            sizes[prefix + f"mlp.W_{part}.weight"] = (
                (192, 576) if part == "down" else (576, 192)
            )
    sizes.update({"final_norm.weight": (192,), "lm_head.weight": (99, 192)})
    rng = torch.Generator().manual_seed(SEED)
    return {
        k: torch.nn.Parameter(
            torch.ones(d)
            if len(d) == 1
            else torch.empty(d).normal_(0.0, 0.02, generator=rng)
        )
        for k, d in sizes.items()
    }


RATES = 10000.0 ** (-2 * torch.arange(24, dtype=torch.float64) / 48)
ANGLE = torch.arange(4)[:, None] * RATES
C, S = ANGLE.cos().float(), ANGLE.sin().float()
MASK = torch.full((4, 4), -torch.inf).triu(1)


def rotate(v):
    x, y = v[..., ::2], v[..., 1::2]
    return torch.stack((C * x - S * y, C * y + S * x), -1).flatten(-2)


def normalize(x, scale):
    return x * torch.rsqrt(x.square().mean(-1, keepdim=True) + 1e-6) * scale


def forward(w, ids, mute=-1, record=None):
    x = F.embedding(ids, w["tok_emb.weight"])
    for i in range(2):

        def param(name, block=i):
            return w[f"blocks.{block}.{name}.weight"]

        h = normalize(x, param("attn_norm"))
        q, k, v = [
            F.linear(h, param("attn.W_" + p)).view(-1, 4, 4, 48).transpose(1, 2)
            for p in "QKV"
        ]
        scores = rotate(q) @ rotate(k).transpose(-1, -2) / math.sqrt(48)
        alpha = torch.softmax(scores + MASK, -1)
        mix = alpha @ v
        if mute >= 0 and mute // 4 == i:
            mix[:, mute % 4] = 0
        x = x + F.linear(mix.transpose(1, 2).reshape(-1, 4, 192), param("attn.W_O"))
        h = normalize(x, param("mlp_norm"))
        up = F.silu(F.linear(h, param("mlp.W_gate"))) * F.linear(h, param("mlp.W_up"))
        x = x + F.linear(up, param("mlp.W_down"))
        if record is not None:
            record.append((x, alpha))
    return F.linear(normalize(x, w["final_norm.weight"]), w["lm_head.weight"])[:, -1]


def pairs():
    domain = [(a, b) for a in range(97) for b in range(97) if (a, b) != (17, 42)]
    order = np.random.RandomState(SEED).permutation(len(domain))
    data = [domain[i] for i in order] + [(17, 42)]
    x = torch.tensor([[a, 97, b, 98] for a, b in data])
    y = torch.tensor([(a + b) % 97 for a, b in data])
    return (x[:5645], y[:5645]), (x[5645:], y[5645:])


def batches(n):
    rng = torch.Generator().manual_seed(SEED)
    while True:
        for idx in torch.randperm(n, generator=rng).split(512):
            if len(idx) == 512:
                yield idx


def snapshots(embeddings):
    # Each snapshot gets a fresh basis. Choose one common frequency using the final run.
    def energy(x):
        spec = (abs(np.fft.rfft(x, axis=0)[1:]) ** 2).sum(1)
        return spec / spec.sum()

    freq = int(energy(embeddings[1500]).argmax()) + 1
    angle = 2 * np.pi * freq * np.arange(97) / 97
    out = []
    for step, x in embeddings.items():
        a, b = np.cos(angle) @ x, np.sin(angle) @ x
        a /= np.linalg.norm(a)
        b -= (a @ b) * a
        xy = np.column_stack((x @ a, x @ (b / np.linalg.norm(b))))
        radius = np.linalg.norm(xy, axis=1)
        u, s, _ = np.linalg.svd(x, full_matrices=False)
        svd = u[:, :2] * s[:2]
        for vec in svd.T:
            if vec[abs(vec).argmax()] < 0:
                vec *= -1
        out.append(
            {
                "step": step,
                "tok_emb_svd2d": svd.round(5).tolist(),
                "tok_emb_fourier_spectrum": energy(x).round(6).tolist(),
                "tok_emb_fourier_plane": {
                    "freq": freq,
                    "xy": xy.round(5).tolist(),
                    "radius_cv": float(radius.std() / radius.mean()),
                },
            }
        )
    return out


@torch.no_grad()
def evaluate(w, step, train, test, rows):
    row = {"step": step, "registers": rows}
    for name, (x, y) in [("train", train), ("val", test)]:
        logits = forward(w, x)
        row[name + "_acc"] = (logits.argmax(1) == y).double().mean().item()
        row[name + "_loss"] = F.cross_entropy(logits, y).item()
    pred = forward(w, test[0][-1:])[0]
    row.update(
        probe_pred_token=int(pred.argmax()),
        probe_target_prob=pred.double().softmax(0)[59].item(),
    )
    return row


@torch.no_grad()
def export(w, step, dest):
    raw = b"".join(p.numpy().astype("<f4").tobytes() for p in w.values())
    (dest / f"{step}.f32").write_bytes(raw)
    checks = []
    for a, b in [(17, 42), (42, 17), (96, 1), (0, 0), (64, 52), (36, 77)]:
        for mute in range(-1, 8):
            record = []
            logits = forward(w, torch.tensor([[a, 97, b, 98]]), mute, record)[0]
            checks.append(
                [
                    a,
                    b,
                    mute,
                    int(logits.argmax()),
                    logits.double().softmax(0)[(a + b) % 97].item(),
                    record[0][1][0, 0, 3, 2].item(),
                ]
            )
    return hashlib.sha256(raw).hexdigest(), checks


def register(w, opt, step, before):
    for i, (name, idx) in enumerate(REGISTERS):
        p = w[name]
        state = opt.state[p]
        m = state["exp_avg"][idx].item() / (1 - BETAS[0] ** step)
        v = state["exp_avg_sq"][idx].item() / (1 - BETAS[1] ** step)
        yield {
            "param": name,
            "index": idx,
            "reg": f"R{i}",
            "w_before": before[i],
            "w_after": p[idx].item(),
            "grad": p.grad[idx].item(),
            "m_hat": m,
            "v_hat": v,
            "decay_delta": -RATE * before[i],
            "grad_delta": -RATE * m / (math.sqrt(v) + 1e-8),
        }


def train(dest):
    dest.mkdir(parents=True, exist_ok=True)
    torch.set_num_threads(4)
    torch.use_deterministic_algorithms(True)
    w = init()
    groups = [
        {
            "params": [v for k, v in w.items() if ("norm" in k) == norm],
            "weight_decay": 0.0 if norm else 1.0,
        }
        for norm in (False, True)
    ]
    opt = torch.optim.AdamW(groups, lr=RATE, betas=BETAS, foreach=False)
    tr, val = pairs()
    batches_iter = batches(len(tr[0]))
    rows, embs, digests, reference = [], {}, {}, {}
    for step in range(1501):
        keep = step <= 20 or (step <= 100 and step % 5 == 0) or step % 25 == 0
        regs = []
        if step:
            batch = next(batches_iter)
            opt.zero_grad(set_to_none=True)
            F.cross_entropy(forward(w, tr[0][batch]), tr[1][batch]).backward()
            torch.nn.utils.clip_grad_norm_(list(w.values()), 1.0)
            if keep:
                before = [w[k][idx].item() for k, idx in REGISTERS]
            if step == 1:
                # One separate SGD step on *identical* clipped gradients.
                clone = [
                    torch.nn.Parameter(w[k][idx].detach().clone())
                    for k, idx in REGISTERS
                ]
                for p, (k, idx) in zip(clone, REGISTERS):
                    p.grad = w[k].grad[idx].clone()
                torch.optim.SGD(clone, lr=RATE, weight_decay=1.0, foreach=False).step()
                sgd = [{"w_after": p.item()} for p in clone]
            opt.step()
            if keep:
                regs = list(register(w, opt, step, before))
        if keep:
            rows.append(evaluate(w, step, tr, val, regs))
        if step in (0, 1, 50, 275, 400, 1500):
            x = w["tok_emb.weight"][:97].detach().double().numpy()
            embs[step] = x - x.mean(axis=0)
            print(step, rows[-1]["probe_pred_token"], rows[-1]["val_acc"], flush=True)
        if step in (275, 1500):
            digests[step], reference[step] = export(w, step, dest)
            print(step, digests[step], flush=True)
    report = {
        "layout": [(k, list(v.shape)) for k, v in w.items()],
        "sha256": digests,
        "steps": rows,
        "snapshots": {"items": snapshots(embs)},
        "rope_schedule": {"thetas_rad_per_pos": RATES.tolist()},
        "sgd_vs_adamw_step0": {
            "sgd": {"registers": sgd},
            "adamw": {"registers": rows[1]["registers"]},
        },
    }
    for name, body in [("readings", report), ("reference", reference)]:
        (dest / f"{name}.json").write_text(
            json.dumps(body, allow_nan=False, separators=(",", ":")) + "\n"
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dest", type=Path, help="new directory for generated data")
    args = parser.parse_args()
    if args.dest.exists():
        parser.error("choose a new directory to avoid changing reference data")
    train(args.dest)
