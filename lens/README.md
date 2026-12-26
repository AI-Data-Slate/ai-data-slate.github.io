# Slate Lens

An instrument for teaching how a decoder works. The [web edition](https://ai-data-slate.github.io/lens/#attention) loads the needed checkpoints on demand. The download **Slate-Lens.html** inlines both. Open the download directly in a modern browser. Neither version submits input anywhere. The mini-corpus for byte pairs and the example router are separate experiments, not parts of the decoder.

## Link a lesson

Use the full URL in the video description. In the matching archive README, put one standalone `Slate Lens:` line with the same canonical URL with the release metadata, above the first `##` heading. Lines inside fenced examples or further down are ordinary text, and the line never becomes part of the synopsis. Once the release has a video, the site puts a matching action on the archive card and on the episode itself. Use one of the twelve named fragments, not a timestamp or an arbitrary address. Pages validates the lesson name during the build.

```text
Slate Lens: https://ai-data-slate.github.io/lens/#attention
```

| Fragment | Try it | What is actually running |
| --- | --- | --- |
| `#attention` | Where did the equals sign look? Mute block 1, head 1. | Fresh forward pass; zero one head before the output projection at all positions. |
| `#layers` | Where does 59 begin to lead at step 1,500? | Final norm and output projection applied after each residual addition. Intermediate predictions are probes. |
| `#training` | Compare 275, 550 and 625. | Playback of 93 logged measurements. No invented intermediate steps. |
| `#weights` | Find row 17, column 0. Why do SGD and AdamW disagree? | Two FP32 snapshots, plus four logged gradient histories. |
| `#geometry` | Did it learn a circle, or did we choose the camera? | Six embedding snapshots, two projections; frequency selected on the final checkpoint. |
| `#tokenizer` | Compare an integer ID with the UTF-8 bytes spelling it. | Live byte-pair merges on the current text. No production tokenizer. |
| `#position` | Try plane 0, then 23. | Rotate one pair from a real query. The dial is isolated from the output. |
| `#sampling` | Change the draw, then change the temperature. | Live, rank-ordered sampling from fixed logits. |
| `#lora` | Correct one sum. Did that fix its reverse? | Train a rank-one output adapter from scratch in memory. Not a generalization test. |
| `#memory` | Double the context or halve bytes per component. | Calculated dense K/V payload, not measured VRAM. |
| `#quantization` | Can a different leading ID survive coarse rounding? | Round and dequantize one symmetric grid per parameter array, rerun. Not an integer kernel. |
| `#routing` | Cross a boundary with one or two experts active. | Standalone hand-set two-input teaching model, not a prompt trace. |

For chapter links in the attention study, `#training/winner`, `#attention/final` and `#attention/muted` start at the first logged win and the two sides of the final intervention. The regular lesson names are for the archive metadata. Share a lesson URL, not a saved browser state.

## Check the evidence

The data comes entirely from integer pairs. `train.py` produces the two raw checkpoints, the numeric training and geometry readings and a set of independent forward-pass targets. The ordered pair (17,42) is always withheld. The remaining 9,408 pairs are permuted with NumPy RandomState seed 42. AdamW trains on the first 5,645 in batches of 512, dropping the last incomplete batch. Only the logits at `=` contribute to the training loss. The model predicts across **all 99** IDs, not just the possible numeric answers. Each checkpoint contains 997,440 little-endian float32 numbers in the layout in `data/readings.json`. For each named matrix, rows correspond to output coordinates (embedding rows instead correspond to IDs).

Run the checks from the repository root with Node 20+:

```sh
node lens/test_forward.cjs
node lens/test_experiments.cjs
```

The browser regression covers offline startup, on-demand checkpoint loading, number entry and the tokenizer editor. It needs Node 22+ and Chrome or Chromium (set `CHROME` to pick one), and runs against a built site:

```sh
python3 build.py --episodes-dir ../episodes --out _site
node lens/test_browser.cjs _site
```

Each PyTorch reference row is `[a, b, mutedHead, winningID, probabilityOfTarget, firstHeadAttentionFromEqualsToSecondOperand]`. Heads in the file are zero-based, `-1` is intact. There are six inputs × nine settings × two snapshots. The UI numbers heads and blocks from one. Tests also check mask zeros and that each row sums to one.

To train an independent copy in a **new** directory, use Python 3.13, CPU PyTorch 2.16.0 and NumPy 2.5.5, then run:

```sh
OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 python3 lens/train.py new-run
```

Compare the new hashes and readings before replacing any files. CPU, library and reduction-order differences may produce a different trajectory. Never silently substitute data for an existing film. Regular website builds read the checked-in data and do not install PyTorch or run training.

The presentation is original. Further reading: [Transformer Explainer](https://poloclub.github.io/transformer-explainer/), [LLM Geometry](https://github.com/ContextLab/llm-geometry), [LLM Playground](https://github.com/srinipusuluri/llm_playground), [RoPE](https://arxiv.org/abs/2104.09864), [logit lens limitations](https://arxiv.org/abs/2303.08112), [LoRA](https://arxiv.org/abs/2106.09685).
