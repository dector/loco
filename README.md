# Loco

<p align="center">
  <img src="docs/Loco.webp" alt="Loco" width="640">
</p>

:robot: Vibetalk:

One native, resizable view of existing terminals from multiple spaces and tabs. Nested subdivisions, per-cell **+ Add** picker, grid controls, and saved layouts. No replacement app shell, HTML embed, network port, or Rust build.


## Install

Copy `native/` to the machine running Herdr Desktop, then run:

```sh
uv run native/install.py
```

Run the same `uv run native/install.py` command again to update; existing code is backed up and saved assignments and split sizes are preserved. Plain Python 3.9+ also works (`python3 native/install.py`); the installer has no third-party dependencies.

Open Herdr's command palette and select **Focus View: open cross-space terminal board**. The installer uses your Herdr binary to validate the mod, leaves built-in files untouched, and backs up existing Focus View code before updating.

**Important:** this uses Herdr's supported **terminal composition** API. Choose individual live terminals from tabs; whole-tab embedding, original tab split topology, and mod-pane mirroring require additional Rust support. Source tabs remain unchanged and running.

See **[native/README.md](native/README.md)** for controls, compatibility, updates, uninstall, and VM-to-desktop installation.

## Test and package

Node 20+ for JavaScript tests; Python 3 for installation and packaging. No npm dependencies.

```sh
npm test
npm run test:installer
npm run check:native        # requires herdr-app on PATH
npm run bundle             # produces dist/herdr-focus-view.zip
```

`HERDR_APP_BIN=/path/to/herdr-app npm run check:native` selects a checker explicitly. Herdr 0.1.20's real checker has passed all view branches. A full live desktop smoke test is still required; no running Herdr desktop/GPU session is available in this VM.

## Files

- `native/mods/focus-view/main.js` — GPUI controls, picker, and overlays.
- `native/mods/focus-view/model.js` — pure layout transformations and cross-space catalog.
- `native/layouts/focus-view.json` — starting personal layout.
- `native/install.py` — checked installation, automatic updates, backups.
- `tests/` — model/safety tests, installer tests, native view checks.
- `archive/web-prototype/` — superseded standalone mock, **not** part of the native install.
