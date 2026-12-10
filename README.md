# AI Data Slate — site

The [AI Data Slate](https://ai-data-slate.github.io/) episode archive, blog and feed.

Source of truth: [`AI-Data-Slate/episodes`](https://github.com/AI-Data-Slate/episodes). This repo holds only the static generator (`build.py`), its sanity test (`test_build.py`), the stylesheet and the Pages workflow. Nothing is duplicated by hand: each `epNN-*` folder in the episodes repo becomes a post with its YouTube embed, chapters, sources, lab links and full transcript.

## Build locally

```sh
git clone https://github.com/AI-Data-Slate/episodes.git episodes
python3 build.py --episodes-dir episodes --out _site
python3 test_build.py --episodes-dir episodes --site-dir _site
python3 -m http.server 8000 --directory _site
```

`build.py` uses only the Python standard library and finishes in well under a second. To add an episode, push a new `epNN-*` folder with a `README.md` containing `Video: https://youtu.be/<id>` and a `transcript.md` to the episodes repo `main`. A push triggers the workflow here via `repository_dispatch` when a cross-repo token is configured, and the daily 06:17 UTC build picks it up otherwise.

## Publishing

`.github/workflows/pages.yml` rebuilds on push, manual dispatch, daily schedule and `repository_dispatch` (`episodes-updated`), then deploys through the official GitHub Pages actions. Enable Pages once with:

```sh
IKITCLAW_ADMIN_WRITE=1 IKITCLAW_PAGES_WRITE=1 ikitclaw gh AI-Data-Slate/ai-data-slate.github.io -- api -X POST repos/AI-Data-Slate/ai-data-slate.github.io/pages -f build_type=workflow
```
