# Focus View — native Herdr mod

A single native view for existing terminals across spaces and tabs. JavaScript GPUI + JSON layout; no HTML, browser, server, port, or Rust build.

## Install on your desktop

Run this **on the computer running the Herdr desktop app**, not an isolated agent VM. Use [uv](https://docs.astral.sh/uv/) (or Python 3.9+) and have `herdr-app` on PATH. If this folder is in a VM, copy the `native` folder out first, or unpack the `dist/herdr-focus-view.zip` bundle on your desktop.

```sh
uv run install.py
```

From the repository root:

```sh
uv run native/install.py
# Update an existing installation:
uv run native/install.py
```

PEP 723 metadata declares Python 3.9+ and no dependencies. uv can provision Python if needed; no manual virtual environment or package installation is required. Keep the script beside its `mods/` and `layouts/` folders—running only a remotely fetched script is not supported. Plain `python3 install.py` also still works.

The installer checks the mod with your actual Herdr binary **before installation**, then installs only:

```
~/.config/herdr-app/mods/focus-view/
~/.config/herdr-app/layouts/focus-view.json
```

`HERDR_APP_HOME` is respected; `--home PATH` selects another app home. The same command installs or updates automatically; no extra flags are needed. Updates back up the previous mod code and preserve assignments and split sizes. Saved cells receive the latest focus-border styling, with a layout backup before migration. Both install artifacts are staged before code is replaced; layout-install failures restore the previous code (or remove the new mod on a first install). `--skip-check` is available only as an explicit escape hatch; do not use it to bypass a real compatibility failure.

It never edits shipped Herdr files, settings, or source tabs. When personal `keys.json` exists, the installer registers Ctrl+Alt+Shift+O by default, preserving other bindings and refusing conflicts. Use `--no-shortcut` to leave keys untouched. Mods are trusted native application code: review before installing.

## Open

In Herdr, open the command palette (**Ctrl+Shift+P**, **Cmd+Shift+P** on macOS), choose **Focus View: open cross-space terminal board**. It switches immediately—there is no confirmation dialog.

Alternatively:

```sh
herdr-app do layout.switch '{"name":"focus-view"}'
```

On Windows, prefer the command palette to avoid shell JSON-quoting differences. Changes to personal mod/layout files hot-reload. Use `herdr-app status` to inspect errors if the new entry does not appear.

### Keyboard shortcut

The installer registers **Ctrl+Alt+Shift+O** by default: outside Focus View it switches directly into the board and restores your last focused terminal panel; inside Focus View it leaves and restores the previous layout (or `main` if unavailable). Install or update on your Herdr desktop machine:

```sh
uv run native/install.py
```

Start Herdr once first so its personal `keys.json` exists. The installer preserves other bindings, backs up the previous file, and refuses an occupied shortcut. Key changes hot-reload.

Or manually merge these bindings into `~/.config/herdr-app/keys.json` (keep the other entries):

```json
{
  "global": { "ctrl-alt-shift-o": "mod.open:focus-view" },
  "layout:focus-view": { "ctrl-alt-shift-o": "focus-view.leave" }
}
```

### Panel fullscreen shortcut

Each panel can hold multiple terminal tabs. Use the panel menu’s **Add tab** to select another terminal, and **Remove tab** to drop the current tab without stopping its session. Footer dots on the center-facing side of the title (after left-aligned titles, before right-aligned titles) show the active tab (●) and inactive tabs (○). The title group faces inward: right-aligned in cells on the left half of the board, left-aligned in cells on the right half. Cells centered on the board default to right alignment. Position is estimated from nested split weights, without screen-coordinate tracking. Click a dot or press **Alt+, / Alt+.** to cycle tabs in the focused panel (wrapping at either end). The selected terminal receives keyboard input; background sessions keep running. Tab switching pauses during fullscreen. Rerun the installer to register these layout-scoped shortcuts (`--no-shortcut` skips them).

**Ctrl+Alt+.** toggles a temporary overview of all tabs in the focused panel. Tabs appear in two columns; an odd final tab spans the last row (2: `A B`; 3: `A B / C C`; 4: `A B / C D`). Press it again or click **Restore** to return. The board and its assignments stay unchanged; tab cycling and board navigation pause during overview. Rerun the installer to migrate the old Alt+[/] bindings and register the new shortcuts.

**Ctrl+Alt+F** opens the active terminal in a fullscreen overlay; press it again or click **Restore** to return. The original board stays mounted underneath with unchanged splits, sizes, and assignments, so unrelated terminal views are not detached and replayed. Only the expanded session changes terminal size and may redraw. Esc is passed to the terminal, not used to close fullscreen. Directional board navigation pauses while fullscreen; editing the board or leaving Focus View closes fullscreen first. No Herdr rebuild is needed. The binding applies only in Focus View; rerun the installer on your desktop to register it (`--no-shortcut` skips it). Conflicting Focus View bindings are refused.

### Directional navigation shortcuts

**Layout Overview:** Open **Overview · O** immediately after Focus in the action menu. A separate, resizable overview window shows the board as nested, labeled subdivision borders (side-by-side or stacked), with numbered tiles and every tile's terminal tabs, including empty and folded tiles. The tile count shows the global 16-tile limit. Click a tile to select it; click it again to deselect and cancel destination mode. Clicking another tile normally only changes selection—it does not swap tiles. With nothing selected, movement and destination controls are disabled. To move a tile **into an existing group**, drag it onto that group's **Move into** area (appends it) or a **+** insertion slot (sets its exact position). This reparents the tile without creating another subdivision, regardless of the selected tile operation. Alternatively select the source, click **Choose destination…**, then click a group area or + slot. **Move to parent group ↑** takes the selected tile out of its current group into the parent, immediately after the old group; the old group collapses if only one tile remains. **Earlier in group / Later in group** reorder immediate siblings without changing groups. The **Inside** breadcrumb shows the selected tile's ancestors. For tile-to-tile actions, select **Swap**, **New split left/right/above/below**, or **Merge as tabs**, then drag onto another tile (or choose it as destination). New split creates a subdivision beside the target and collapses the old subdivision; Swap preserves slot sizes. Merge appends every source tab to the target, selects the source's active tab, and removes only the source tile. Neighbor buttons or arrow keys swap the selected tile left/up/down/right. **Undo / Ctrl+Z** reverses overview edits, unless the layout has since changed externally. Escape cancels destination selection first, then closes the window. All edits apply immediately; source sessions keep running. This editor is separate from the existing fullscreen tab overview shortcut.

**Action dialog:** `Ctrl+Alt+,` opens a minimal Focus View action list. Use `j`/`k` to navigate and Enter to select. `Tabs` (`T`, while not searching) opens the Tabs submenu. `Cell` (`C`) follows Tabs and opens the Cell submenu: `Replace` (`P`) closes the action dialog and opens the existing terminal picker for the focused cell's active tab, keeping its other tabs. `Rename` (`R`) follows Replace and opens the cell rename dialog. It changes only this Focus View cell's name, not its tabs or source terminals; leave blank to restore the default title. `Move` (`M`) enters inline movement mode: hold Shift and use `h`/`j`/`k`/`l` to swap the entire cell left/down/up/right, including all tabs, its name and IDs. Empty and offline neighbors are eligible; boundaries do nothing. Layout slot sizes stay in place. Repeated moves keep the dialog's keyboard focus. Enter or Escape returns to Cell; Escape again returns to the root list. Terminal focus is restored only after dismissing the dialog. There, `New Tab` (`N`, while not searching) appends a tab to the current cell and opens the terminal picker. `Move left` (`<`), `Move` (`M`), and `Move right` (`>`) follow New Tab in the Tabs submenu. `Move` opens a destination-cell list (j/k or arrows, Enter to choose, Escape to return). It appends the current tab at the end of the chosen cell, selects it, and focuses that cell. Moving the last tab leaves an empty source cell; source terminals keep running. It is disabled when there is no other cell. Move left/right reorder the active tab, wrapping from first to last or last to first, and keep the submenu open for repeated moves. The action overlay is frameless, with separately bordered cards and a clear gap so the narrower tab map floats below the menu. Its centered squares show the tab order: the current tab is filled and the others are outlined. The diagram updates after every move. Their hotkeys work while not searching. `Close` (`X`, while not searching) is last in the Tabs submenu and removes the current Focus View tab without stopping its source terminal. It asks for confirmation with Yes selected by default: Enter confirms; Escape or No returns to Tabs without closing the dialog. Escape returns from any submenu to its parent; only Escape at the root action list closes the dialog. `Focus on next (N)` (`F`, while not searching) is always first and shows the pending count. It is disabled when the queue is empty. It visits the oldest pending done/blocked agent on the board, including hidden cell tabs. Each status episode is visited once; a new reported status timestamp makes it eligible again. Working, idle, offline, and non-board terminals are skipped; an empty queue leaves focus unchanged. Errors and input requests qualify when the agent reports `blocked`. `Exit` is always last and leaves Focus View. `Ctrl+Q` also exits, only while this menu is open (including during search). Press `/` to activate search; Escape returns to navigation, then closes the dialog. Rerun the installer to add the shortcut.

The installer also maps your existing `pane.go:left`, `pane.go:right`, `pane.go:up`, and `pane.go:down` shortcuts to `focus-view.go:left`, `focus-view.go:right`, `focus-view.go:up`, and `focus-view.go:down` in `layout:focus-view`. This lets those shortcuts navigate the board's cells, including empty cells. Empty cells receive keyboard focus and the same active highlight; input no longer goes to the previously focused terminal. Click an empty cell's body or footer to focus it, or use the directional shortcuts to move into and out of it. Offline terminal assignments are still skipped. It uses your actual key chords, not hard-coded defaults. Global bindings and other contexts remain unchanged; existing Focus View native navigation bindings are migrated, while custom/non-navigation overrides are preserved.

**Rerun the installer on your desktop to install these mappings**, even if the mod code has already hot-reloaded. Rerun it after changing your native navigation shortcuts, and review existing layout-specific overrides: the installer does not overwrite custom bindings (including previously installed `focus-view.go:*` bindings). `--no-shortcut` skips all key edits, including navigation remapping. If `keys.json` does not exist, start Herdr once and rerun the installer.

Native `pane.go:*` actions, including `herdr-app do pane.go ...` CLI calls, still operate on Herdr's native pane tree, not Focus View's composed terminal cells. The installer only changes layout-scoped keyboard bindings; it does not change the native CLI action's behavior.

## Controls

- Directional shortcuts move between live, assigned cells using the board's split geometry, preferring cells aligned with the current one. Empty/offline cells are skipped; navigation does not wrap at the board edge.
- Each panel has a footer below its content with an inward-aligned, bold 11px name using the configured terminal font (default: JetBrains Mono), with normal letter spacing. The footer is a compact 22px tall. The footer always matches the theme background. Its title has a subtle translucent backing, with semi-transparent text when inactive and fully opaque focus-colored text when focused. Hover over the footer to reveal tab indicators followed by the four split buttons in the title’s auto-detected position. Split icons use the foreground color and turn focus-gold only when individually hovered. The opposite side shows the original Herdr space/tab/terminal path, then Replace, then the menu button. Equal-width side lanes keep progress status centered independently of the title and controls. Choose **Rename** in the menu to set a Focus View-only panel name; leave it blank to restore the default. Source tabs and terminals are never renamed.
- **Fold cell** in the cell menu (or **▾** on footer hover) hides the terminal body, leaving a compact name strip. Click the strip to expand and restore the previous size. Vertical subdivisions shrink to a 26px-tall horizontal name line; horizontal subdivisions shrink to a 26px-wide full-height strip with the name rotated 90°. Rotated names use bundled DejaVu Sans outlines (see `fonts/LICENSE`) rendered as cached SVG assets, without a browser or host rotation API. Tabs, names, and terminal assignments are preserved in saved layouts; source terminals keep running. Focusing a folded cell leaves it folded; expansion is an explicit action only.
- Panel footers show the active terminal’s live agent state in the center: Herdr’s own animated spinner for **Working**, a **Needs you** badge for blocked/input requests, or a filled **Done** dot. Idle tabs hide the activity indicator. Hover the indicator for its label. Status follows panel tab switches and also appears in fullscreen; empty, offline, and non-agent terminals have no indicator. The spinner reuses Herdr’s built-in `mods/workspace-chrome/spinner.svg` and native animation (no polling or custom animation timer).
- The focused terminal cell has a **1px muted border**, without a focus dot or an accented footer separator. Clicking the footer title focuses its terminal. The enclosing border updates on host-driven focus renders, writing the layout only when border colors change. No polling is used.
- **+ Add** in an empty cell: searchable picker across all spaces, tabs, and connected machines.
- **Replace**: switch that cell's terminal.
- **Split icons**: split left, right, up, or down using Lucide `columns-2-plus-left`, `columns-2-plus-right`, `rows-2-plus-top`, and `rows-2-plus-bottom`. The new empty panel appears in the chosen direction; subdivisions can themselves split. All four actions are also in the panel menu. Hover for labels. Icons and their license are bundled locally.
- **…**: explicit split actions, clear the terminal while keeping its cell, or remove the cell and collapse its parent subdivision.
- Drag native dividers to resize containers and subdivisions. Herdr saves their sizes.
- The top navigation panel stays hidden until you move the cursor to the board’s top edge (a 4px reveal strip). It slides down over the board without moving or resizing terminals, stays open while hovered, and slides back up when the cursor leaves. Keyboard shortcuts work while it is hidden.
- **Grid**: choose 1–4 columns and 1–4 rows. Existing assignments are kept in reading order. Smaller grids that would lose assignments are rejected. Grid replacement deliberately resets custom subdivisions and divider sizes.
- **+ Cell**: add a blank cell without rebuilding the other cells. Up to 16 cells.
- **Leave focus**: return to the previous layout, or `main` if unavailable. Your selected cell is remembered and refocused the next time you enter, including empty cells (assigned terminals must still be live).
- Picker: **New Terminal** is always first. It creates a source terminal tab in the project (Herdr space) of the cell group's first assigned tab, then selects it in the current cell tab. Empty groups use the active project; unavailable projects disable creation. Existing source tabs keep running. Search, hover or ↑/↓ to preview, Enter/click to add, Escape to close; Previous/Next page through long result lists. The preview shows the space/tab, terminal title, folder, and the last 20 output lines; **Refresh** reads a new snapshot without sending input or switching tabs. Output is available only when Herdr has an attached terminal view; otherwise the panel explains the limitation.

The layout itself is the persisted source of truth. Structural edits read the current layout first, including its saved divider weights; there is no stale parallel layout stored in mod state.

When Herdr removes a confirmed-closed terminal's body, its cell selects the previous tab (the next tab if the first was closed), or becomes empty if it was the last tab. Closing a Focus View tab uses the same selection rule. The focused cell receives a keyboard-focus handoff after the change, including when it becomes empty; closing a source in an unfocused cell does not steal focus. Cell identity is preserved and the rest of the board stays editable. While visible, the toolbar checks once per second and writes only when a repair is needed. Actions also recover immediately, so there is no wait before Replace/Clear/Remove. This is separate from an offline terminal whose body is still present: that assignment is retained for reconnect.

Older Focus View layouts automatically move cell headers below their content and migrate resizable headers to fixed footers without rebuilding their grid, assignments, or divider sizes. Toolbar/cell fixed-header flags and legacy header height are also canonicalized. Unrecognized corruption is reported, not silently rebuilt.

## What the native API can and cannot do

**This version composes live terminal panes, not entire tab surfaces.** A multi-pane tab lists each terminal separately. Its original layout is not moved, changed, or reproduced. Tabs containing only native mod panes appear as unsupported, not as fake terminal previews. Missing/offline terminals are disabled in the picker; already selected cells retain their address and offer Replace/Clear when a source becomes unavailable.

A terminal can appear once in this Focus View. Duplicate selections are rejected to avoid competing sizes within the board. The original source pane still exists: this is another view of the **same running terminal**, not a separate shell or independent copy. Its program has one grid size, governed by Herdr/core's multi-view size ownership.

Clear/remove/leave actions never run `pane.close`, `tab.close`, `terminal.kill`, or any process command. Existing source tabs keep running. Standard pane split/close/zoom shortcuts do not apply to composition blocks; use this view's controls.

For **whole tabs**, including their split topology and mod panes, Herdr needs additional Rust renderer/model support. That is not included here.

## Compatibility and validation

Validated with **Herdr app 0.1.20** using its actual `herdr-app check` command, including all view branches. APIs were checked against upstream commit `a5b0c75000d0c23e2afbc55d096daf085b7a4982`. Your installed `AGENTS.md`, `herdr.d.ts`, and `gpui-kit.d.ts` remain authoritative. Earlier versions are not guaranteed compatible.

Automated checks are not a full native visual/input test. This VM has no running Herdr desktop/GPU session; real terminal input, sizing, drag feel, and machine reconnect behavior still need a smoke test in your app.

Useful commands on your desktop:

```sh
herdr-app check ~/.config/herdr-app/mods/focus-view
herdr-app status
herdr-app shot focus-view.png
```

If needed, switch back through the command palette or run `herdr-app do layout.switch '{"name":"main"}'`. Herdr's emergency reset is **Ctrl+Alt+Shift+Escape**.

## Uninstall

Leave Focus View first. Back up `layouts/focus-view.json` if you want to keep your assignments, then remove only `mods/focus-view/` and `layouts/focus-view.json` from your app home. Do not remove any spaces or tabs. Previous code copies, if updated, are under `focus-view-backups/`.

## Sources

- [Official layout/mod guide](https://github.com/herdrdev/herdr-app/blob/master/defaults/AGENTS.md)
- [Native API declarations](https://github.com/herdrdev/herdr-app/blob/master/defaults/herdr.d.ts)
- [Layout schema](https://github.com/herdrdev/herdr-app/blob/master/src/layout.rs)
- [Renderer / composition implementation](https://github.com/herdrdev/herdr-app/blob/master/src/window.rs)
