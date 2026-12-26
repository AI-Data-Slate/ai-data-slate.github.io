# AI Data Slate — site

The [AI Data Slate](https://ai-data-slate.github.io/) episode archive, blog and feed.

Source of truth: [`AI-Data-Slate/episodes`](https://github.com/AI-Data-Slate/episodes). This repo holds the static generator, tests, style, Pages workflow and the Slate Lens interactive lab. Nothing is duplicated by hand: each `epNN-*` folder in the episodes repo becomes a post with its YouTube embed, chapters, sources, lab links and full transcript.

## Slate Lens

[Open the interactive companion](https://ai-data-slate.github.io/lens/#attention) or use its offline download. The generator builds both from `lens/`. No trained arrays are loaded on the homepage; live experiments request only the snapshots they need. See [the lesson map, reproducible training recipe and tests](lens/README.md). A single `Slate Lens: https://ai-data-slate.github.io/lens/#attention` metadata line above the first `##` heading of an archive README links the corresponding video to its experiment. Do not add links to unreleased videos.

## Build locally

```sh
git clone https://github.com/AI-Data-Slate/episodes.git episodes
python3 build.py --episodes-dir episodes --out _site
python3 test_build.py --episodes-dir episodes --site-dir _site
python3 -m http.server 8000 --directory _site
```

`build.py` uses only the Python standard library and finishes in well under a second. To add an episode, push a new `epNN-*` folder with a `README.md` containing `Video: https://youtu.be/<id>` and `Published: YYYY-MM-DD` on separate lines and a `transcript.md` to the episodes repo `main`. A push triggers the workflow here via `repository_dispatch` when a cross-repo token is configured, and the daily 06:17 UTC build picks it up otherwise.

Shorts live in `shorts/<slug>/` with `Video: https://youtube.com/shorts/<id>`. The channel trailer lives in `trailer/` and uses a `youtu.be` link. Both use the same `Published: YYYY-MM-DD` line and `transcript.md` as full episodes. Use the public YouTube release date, not a date from a citation.

Hermes add-ons live in `pets/<name>/` and `themes/<name>/`. Each package README becomes a card in the home page's Extras section: the `# ` heading is the title, the first paragraph is the description and the first image on its own line is the preview. A package without a preview image fails the build.

## Floating Nine

`static/nine.js` floats Nine around the edges of every page. He stays out of the reading column, stops moving when the visitor prefers reduced motion, and can be hidden from the footer. `static/art/nine-sheet.webp` is five rows of the pet spritesheet in the episodes repo; the script header says which ones.

## Publishing

`.github/workflows/pages.yml` rebuilds on push, manual dispatch, daily schedule and `repository_dispatch` (`episodes-updated`), then deploys through the official GitHub Pages actions. Enable Pages once with:

```sh
IKITCLAW_ADMIN_WRITE=1 IKITCLAW_PAGES_WRITE=1 ikitclaw gh AI-Data-Slate/ai-data-slate.github.io -- api -X POST repos/AI-Data-Slate/ai-data-slate.github.io/pages -f build_type=workflow
```
