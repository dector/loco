import { View, div, svg } from "gpui-kit";
import { mkdir, writeFile } from "fs/promises";
import { createHash } from "crypto";
import { appHome } from "herdr";
import { foldLabelSvg } from "./fold-label.js";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { theme, settings, props, layout, layouts, spaces, panes, terminals, agents, run, shared, setShared, openOverlay, closeOverlay, checking, focused, terminalRows, nextCommand, window as appWindow } from "herdr";
import { MOD, ROOT, MAX_CELLS, PANEL_RADIUS, ACTIVE_BORDER, normalizeLayout, cells, findCell, selection, splitCell, removeCell, assignCell, renameCell, reshape, addCell, catalog, directionalCell, restorePanelVisibility, panelTabs, activeTab, addTab, switchTab, removeTab, attentionQueue, titleSide, moveCell, swapCells, relocateCell, mergeCells, moveCellToGroup, promoteCell, reorderCell, moveTab, moveTabToCell, isFolded, foldAxis, toggleFoldCell } from "./model.js";

// Native GPUI only. Existing sessions are never moved, killed, or relabelled.
// New Terminal explicitly creates a source tab in the cell's project.
const PAGE_SIZE = 6;
const RECENT_KEY = "focus-view.recent-terminals";
const ACTIVE_KEY = "focus-view.active-terminal";
const CELL_KEY = "focus-view.active-cell";
const EMPTY_KEY = "focus-view.empty-focus";
const TAB_FOCUS_KEY = "focus-view.tab-focus";
const ACTIONS_OWNER_KEY = "focus-view.actions-owner";
const ACTIONS_FOCUS_KEY = "focus-view.actions-focus";
const ZOOM_KEY = "focus-view.panel-zoom";
const ATTENTION_KEY = "focus-view.attention-served";
const ACTIONS = {
  Overview: { key: "o", icon: "columns-2-plus-right" },
  Tabs: { key: "t", icon: "chevron-right", menu: "tabs" },
  Cell: { key: "c", icon: "chevron-right", menu: "cell" },
  "New Tab": { key: "n", icon: "plus" },
  "Move left": { key: "<", icon: "crosshair" },
  "Move right": { key: ">", icon: "crosshair" },
  Close: { key: "x", icon: "x" },
  Replace: { key: "p", icon: "crosshair" },
  Rename: { key: "r", icon: "crosshair" },
  Move: { key: "m", icon: "crosshair" },
  Exit: { key: "Ctrl+Q", icon: "log-out" },
};
const actionInfo = label => ACTIONS[label] ?? { key: "f", icon: "crosshair" };
const SPLITS = [
  { id: "left", direction: "left", icon: "columns-2-plus-left", label: "Split left" },
  { id: "x", direction: "right", icon: "columns-2-plus-right", label: "Split right" },
  { id: "up", direction: "up", icon: "rows-2-plus-top", label: "Split up" },
  { id: "y", direction: "down", icon: "rows-2-plus-bottom", label: "Split down" },
];

export default class FocusView extends View {
  options() { return props() ?? {}; }

  init(_props, cx) {
    this.error = "";
    this.columns = 2;
    this.rows = 2;
    this.at = 0;
    this.page = 0;
    this.filter = "";
    this.handle = cx.focus_handle();
    this.afterMount = callback => cx.timer.after(0, callback);
    this.after = (ms, callback) => cx.timer.after(ms, callback);
    this.foldLabels = new Map();
    this.loadFoldLabel = title => {
      if (this.foldLabels.has(title)) return this.foldLabels.get(title);
      const label = foldLabelSvg(title);
      const key = createHash("sha256").update(title).digest("hex");
      const path = `mods/focus-view/.fold-labels/${key}.svg`;
      const entry = { ...label, path, ready: false };
      this.foldLabels.set(title, entry);
      if (!checking()) cx.timer.after(0, () => cx.spawn(async () => {
        try {
          const folder = `${appHome()}/mods/focus-view/.fold-labels`;
          await mkdir(folder, { recursive: true });
          await writeFile(`${folder}/${key}.svg`, label.source);
          entry.ready = true;
        } catch (error) { this.error = `Cannot render folded name: ${error.message ?? error}`; }
        cx.notify();
      }));
      return entry;
    };
    this.focusOwner = `${Date.now()}-${Math.random()}`;
    if (!this.options().role || this.options().role === "launch") {
      if (!checking()) {
        if (shared("layout") === MOD) this.leave();
        else this.enter();
      }
    }
    if (this.options().role === "toolbar" && !checking()) {
      // Wait until the layout and its terminal views have been mounted. Do not
      // let the host's default first-pane focus overwrite our saved panel.
      setShared("focus-view.toolbar-open", false);
      setShared(EMPTY_KEY, null);
      setShared(TAB_FOCUS_KEY, null);
      this.restorePending = true;
      cx.timer.after(0, () => {
        if (shared("layout") === MOD) run("layout.resize", { id: "fv-toolbar", px: 4 });
        this.restoreZoom();
        this.restoreFocus();
      });
      cx.spawn(async () => {
        for (;;) {
          const command = await nextCommand();
          if (shared("layout") !== MOD) continue;
          if (command === "leave") this.leave();
          else if (command === "toggle-zoom") this.toggleZoom();
          else if (command === "focus-attention") this.focusAttention();
          else if (command === "toggle-overview") this.toggleOverview();
          else if (command === "actions") {
            const cell = this.activeCell() ?? findCell(this.current(), shared(CELL_KEY));
            // Dialog overlays are dismissed by the host on Escape before the
            // menu can navigate back. Windows leave Escape to the focused mod.
            openOverlay({ mod: MOD, kind: "window", frame: "none", props: { role: "actions", cell: cell?.id }, width: 420, height: 360 });
          }
          else if (command === "tab-next" || command === "tab-prev") this.cycleTab(command === "tab-next" ? 1 : -1);
          else if (command === "focus-assignment") this.finishAssignmentFocus();
          else if (command.startsWith("focus-cell:")) this.attempt(() => this.focusCell(command.slice(11)));
          else if (command.startsWith("go:")) this.navigate(command.slice(3));
        }
      });
    }
    if (this.options().role === "toolbar-panel" && !checking()) {
      cx.timer.after(0, () => { this.toolbarVisible = true; cx.notify(); });
    }
    if (this.options().role === "actions") {
      setShared(ACTIONS_OWNER_KEY, this.focusOwner);
      setShared(ACTIONS_FOCUS_KEY, null);
      this.setActionMenu(null, cx);
      cx.timer.after(0, () => this.focusActions());
    }
    if (this.options().role === "layout-overview") {
      this.overviewSelected = this.options().cell ?? cells(this.current())[0]?.id;
      this.overviewMode = "swap";
      this.overviewUndo = [];
      cx.timer.after(0, () => this.handle.focus());
    }
    if (this.options().role === "rename") {
      const cell = findCell(this.current(), this.options().cell);
      const header = cell?.children.find(child => child.content?.props?.role === "cell");
      this.input = InputState.new({ placeholder: "Panel name", value: header?.content.props.name ?? "" });
      this.input.on("submit", (_event, cx) => this.rename(cx));
      this.input.focus();
    }
    if (this.options().role === "picker") {
      this.input = InputState.new({ placeholder: "Search every space, tab, terminal, or folder…" });
      this.input.on("change", (_event, cx) => {
        this.filter = this.input.value(); this.at = 0; this.page = 0; this.error = ""; cx.notify();
      });
      this.input.on("submit", (_event, cx) => this.choose(this.pickerEntries()[this.at], cx));
      this.input.focus();
    }
  }

  // Read on every render so native light/dark and custom theme changes stay live.
  colors() { return theme(); }
  close(cx) {
    this.pickerClosed = true;
    if (shared(ACTIONS_OWNER_KEY) === this.focusOwner) {
      setShared(ACTIONS_OWNER_KEY, null);
      setShared(ACTIONS_FOCUS_KEY, null);
    }
    if (this.assigningTerminal && shared(TAB_FOCUS_KEY)?.token === this.assignmentToken) setShared(TAB_FOCUS_KEY, null);
    const id = this.options().overlay;
    if (cx) {
      if (shared(EMPTY_KEY)?.owner === this.focusOwner) setShared(EMPTY_KEY, null);
      // View.close(cx) is the host lifecycle hook, including when a native
      // pane/tab-close shortcut dismisses our dialog. Do not recursively close.
      if (this.options().role === "zoom-footer" && shared(ZOOM_KEY)?.overlay === id) setShared(ZOOM_KEY, null);
      return;
    }
    if (id) closeOverlay(id);
    if (this.movedCell) {
      const id = this.movedCell;
      this.afterMount(() => {
        if (shared("layout") === MOD) run(`${MOD}.focus-cell:${id}`);
      });
    }
  }
  current() { return normalizeLayout(layout()); }
  attempt(action, cx) {
    try { action(); this.error = ""; }
    catch (error) { this.error = String(error?.message ?? error); }
    cx?.notify();
  }
  change(transform, cx, close = false) {
    this.attempt(() => {
      this.restoreZoom();
      const next = transform(this.current());
      if (close) this.close();
      run("layout.set", { layout: next });
    }, cx);
  }
  picker(cell) { openOverlay({ mod: MOD, props: { role: "picker", cell }, width: 1100, height: 660 }); }
  button(id, label, action, enabled = true, accent = false) {
    const t = this.colors();
    const compact = id.startsWith("focus-split-") || ["focus-replace", "focus-cell-menu", "focus-fold"].includes(id);
    return div().id(id).px(compact ? 6 : 9).py(compact ? 1 : 5).rounded(5).flex_none().text_size(compact ? 11 : 12)
      .text_color(enabled ? (accent ? t.accent_foreground : t.foreground) : t.dim)
      .bg(accent && enabled ? t.accent : t.surface)
      .when(enabled, node => node.cursor_pointer().hover(style => style.bg(accent ? t.accent : t.hover))
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation()).on_click(action))
      .child(label);
  }
  errorLine() { return div().text_size(11).text_color(this.colors().blocked).child(this.error || (this.assigningTerminal ? "Opening terminal…" : "")); }
  dialog(title, subtitle) {
    const t = this.colors();
    return v_flex().id("focus-dialog").track_focus(this.handle).size_full().min_h(0).p(20).gap(12)
      .bg(t.popover).text_color(t.foreground).text_size(12)
      .on_key_down(event => { if (event.key === "escape") this.close(); })
      .child(h_flex().items_center().gap(10)
        .child(div().flex_1().font_semibold().text_size(18).child(title))
        .child(this.button("focus-close", "Close", () => this.close())))
      .child(div().text_size(11).text_color(t.muted).child(subtitle));
  }

  enter() {
    const previous = shared("layout");
    if (typeof previous === "string" && previous !== MOD) setShared("focus-view.return-layout", previous);
    this.close(); run("layout.switch", { name: MOD });
  }
  activeCell(tree) {
    if (!tree) {
      try { tree = this.current(); } catch { return undefined; }
    }
    const pending = shared(TAB_FOCUS_KEY);
    const switching = pending && findCell(tree, pending.cell);
    if (switching && (selection(switching)?.terminal ?? null) === pending.terminal) return switching;
    let empty = shared(EMPTY_KEY);
    // focused() can still describe the last terminal when a script handle owns
    // the keyboard. The owning view releases this override on host focus loss.
    if (empty?.owner === this.focusOwner && !this.handle.is_focused()) {
      setShared(EMPTY_KEY, null);
      empty = null;
    }
    const emptyCell = empty && findCell(tree, empty.cell);
    if (emptyCell && !selection(emptyCell)) return emptyCell;
    if (empty) setShared(EMPTY_KEY, null);
    const terminal = focused()?.terminal;
    return terminal ? cells(tree).find(cell => selection(cell)?.terminal === terminal) : undefined;
  }
  focusCell(id) {
    const cell = findCell(this.current(), id);
    if (!cell) return;
    const terminal = selection(cell)?.terminal;
    setShared(TAB_FOCUS_KEY, null);
    if (terminal) {
      setShared(EMPTY_KEY, null);
      run("pane.focus", { terminal });
      setShared(ACTIVE_KEY, terminal);
    } else {
      // A real GPUI focus target removes keyboard input from the old terminal.
      this.handle.focus();
      setShared(EMPTY_KEY, { cell: id, owner: this.focusOwner });
    }
    setShared(CELL_KEY, id);
  }
  saveFocus() {
    if (checking() || this.restorePending || shared("layout") !== MOD) return;
    const cell = this.activeCell();
    if (cell && shared(CELL_KEY) !== cell.id) setShared(CELL_KEY, cell.id);
    const terminal = cell && selection(cell)?.terminal;
    if (!terminal || shared(ACTIVE_KEY) === terminal) return;
    try {
      if (cells(this.current()).some(cell => selection(cell)?.terminal === terminal)) setShared(ACTIVE_KEY, terminal);
    } catch { /* Never replace remembered focus from an unrelated/broken layout. */ }
  }
  restoreFocus() {
    if (shared("layout") !== MOD) { this.restorePending = false; return; }
    const terminal = shared(ACTIVE_KEY);
    try {
      const remembered = findCell(this.current(), shared(CELL_KEY));
      if (remembered && !selection(remembered)) { this.focusCell(remembered.id); return; }
      const assigned = typeof terminal === "string" && cells(this.current()).some(cell => selection(cell)?.terminal === terminal);
      if (assigned && terminals().some(item => item.address === terminal && item.state === "live")) {
        run("pane.focus", { terminal });
      }
    } catch (error) {
      this.error = String(error?.message ?? error);
    } finally { this.restorePending = false; }
  }
  navigate(direction) {
    if (checking() || shared("layout") !== MOD || !appWindow()?.visible || shared(ZOOM_KEY)?.overlay) return;
    this.attempt(() => {
      const tree = this.current();
      const live = new Set(terminals().filter(item => item.state === "live").map(item => item.address));
      const from = this.activeCell(tree) ?? cells(tree)[0];
      const target = directionalCell(tree, from.id, direction, live);
      if (target) this.focusCell(target);
    });
  }
  focusAttention() {
    if (checking() || shared("layout") !== MOD || !appWindow()?.visible) return;
    this.attempt(() => {
      const tree = this.current();
      const live = new Set(terminals().filter(item => item.state === "live").map(item => item.address));
      const reports = agents().filter(agent => live.has(agent.address));
      const previous = shared(ATTENTION_KEY) ?? {};
      // Prune resolved/deleted episodes; retain only current board terminals.
      const board = new Set(cells(tree).flatMap(cell => panelTabs(cell).map(tab => tab?.terminal).filter(Boolean)));
      const served = Object.fromEntries(reports.filter(agent => board.has(agent.address) && ["done", "blocked"].includes(agent.status)
        && previous[agent.address]).map(agent => [agent.address, previous[agent.address]]));
      const next = attentionQueue(tree, reports, served)[0];
      setShared(ATTENTION_KEY, served);
      if (!next) return;
      this.restoreZoom();
      const cell = findCell(this.current(), next.cell);
      const delta = next.index - activeTab(cell);
      if (delta) this.cycleTab(delta, cell.id);
      else this.focusCell(cell.id);
      setShared(ATTENTION_KEY, { ...served, [next.terminal]: next.token });
    });
  }
  cycleTab(delta, id) {
    if (checking() || shared("layout") !== MOD || !appWindow()?.visible || shared(ZOOM_KEY)?.overlay) return;
    this.attempt(() => {
      const tree = this.current();
      const cell = id ? findCell(tree, id) : this.activeCell(tree) ?? findCell(tree, shared(CELL_KEY));
      if (!cell || panelTabs(cell).length < 2) return;
      const next = switchTab(tree, cell.id, delta);
      const target = findCell(next, cell.id);
      const terminal = selection(target)?.terminal ?? null;
      const pending = { cell: cell.id, terminal, token: `${this.focusOwner}-${this.tabFocusSequence = (this.tabFocusSequence ?? 0) + 1}` };
      setShared(CELL_KEY, cell.id);
      setShared(EMPTY_KEY, null);
      setShared(TAB_FOCUS_KEY, pending);
      // normalizeLayout resets borders. Author the active border into this same
      // update so a focus-driven render need not replace the new view again.
      target.border = { ...ACTIVE_BORDER };
      run("layout.set", { layout: next });
      // layout.set replaces the terminal body; pane.focus before mounting can
      // target the source pane (or the outgoing view) instead of the new body.
      this.afterMount(() => {
        if (shared(TAB_FOCUS_KEY)?.token !== pending.token) return;
        this.attempt(() => {
          if (shared("layout") !== MOD || !appWindow()?.visible || shared(ZOOM_KEY)?.overlay) return;
          const current = findCell(this.current(), cell.id);
          if (!current || (selection(current)?.terminal ?? null) !== terminal) return;
          if (!terminal || terminals().some(item => item.address === terminal && item.state === "live")) this.focusCell(cell.id);
          // A window overlay survives layout.set, but must reclaim its native
          // focus target, even when the new tab's terminal is offline.
          const owner = shared(ACTIONS_OWNER_KEY);
          if (owner) setShared(ACTIONS_FOCUS_KEY, { owner, token: pending.token });
        });
        if (shared(TAB_FOCUS_KEY)?.token === pending.token) setShared(TAB_FOCUS_KEY, null);
      });
    });
  }
  restoreZoom(overlay) {
    const saved = shared(ZOOM_KEY);
    if (overlay && saved?.overlay !== overlay) { closeOverlay(overlay); return; }
    if (!saved) return;
    // Recover boards hidden by the older zoom implementation on hot reload.
    if (saved.visibility) run("layout.set", { layout: restorePanelVisibility(this.current(), saved.visibility) });
    if (saved.overlay) closeOverlay(saved.overlay);
    setShared(ZOOM_KEY, null);
    if (shared("layout") === MOD && saved.terminal &&
        cells(this.current()).some(cell => selection(cell)?.terminal === saved.terminal) &&
        terminals().some(item => item.address === saved.terminal && item.state === "live")) {
      run("pane.focus", { terminal: saved.terminal });
    }
  }
  toggleOverview() {
    if (checking() || shared("layout") !== MOD || !appWindow()?.visible) return;
    this.attempt(() => {
      const saved = shared(ZOOM_KEY);
      if (saved?.mode === "overview") { this.restoreZoom(); return; }
      const tree = this.current();
      const cell = saved?.terminal ? cells(tree).find(cell => selection(cell)?.terminal === saved.terminal)
        : this.activeCell(tree) ?? findCell(tree, shared(CELL_KEY));
      const terminal = cell && selection(cell)?.terminal;
      if (!cell) return;
      const tabs = panelTabs(cell);
      if (tabs.length < 2) return;
      this.restoreZoom();
      const rows = [];
      for (let i = 0; i < tabs.length; i += 2) {
        rows.push({ id: `fv-overview-row-${i}`, type: "row", resizable: false,
          size: { weight: 1 }, children: tabs.slice(i, i + 2).map((tab, offset) => ({
            id: `fv-overview-tab-${i + offset}`, type: "block", size: { weight: 1 },
            content: tab?.terminal ? { terminal: tab.terminal } : { mod: MOD, props: { role: "overview-empty" } },
          })) });
      }
      // Like zoom, this is a disposable second view, never a layout.set.
      const overlay = openOverlay({ kind: "dialog", modal: true, frame: "none", width: 1, height: 1,
        layout: { id: "fv-overview", type: "column", resizable: false, children: [
          ...rows,
          { id: "fv-overview-footer", type: "block", size: { px: 28 }, content: { mod: MOD,
            props: { role: "zoom-footer", terminal, mode: "overview", title: "Tab overview" } } },
        ] } });
      setShared(ZOOM_KEY, { overlay, terminal, mode: "overview" });
    });
  }
  toggleZoom() {
    if (checking() || shared("layout") !== MOD || !appWindow()?.visible) return;
    this.attempt(() => {
      if (shared(ZOOM_KEY)) { this.restoreZoom(); return; }
      const cell = this.activeCell();
      const terminal = cell && selection(cell)?.terminal;
      if (!cell || !terminals().some(item => item.address === terminal && item.state === "live")) return;
      const header = cell.children.find(child => child.content?.props?.role === "cell");
      // A second view of the same session, above the unchanged board. Never
      // hide or resize board nodes: hidden composition views detach in Herdr.
      // Dialog layout terminals receive focus automatically; Esc stays with
      // the terminal rather than dismissing the overlay.
      const overlay = openOverlay({ kind: "dialog", modal: true, frame: "none", width: 1, height: 1,
        layout: { id: "fv-zoom", type: "column", resizable: false, children: [
          { id: "fv-zoom-terminal", type: "block", content: { terminal } },
          { id: "fv-zoom-footer", type: "block", size: { px: 28 }, content: { mod: MOD,
            props: { role: "zoom-footer", terminal, title: header?.content.props.name || terminal } } },
        ] } });
      setShared(ZOOM_KEY, { overlay, terminal });
      setShared(ACTIVE_KEY, terminal);
    });
  }
  terminalStatus(terminal) {
    if (!terminal || !terminals().some(item => item.address === terminal && item.state === "live")) return null;
    return agents().find(agent => agent.address === terminal)?.status ?? null;
  }
  statusMark(status) {
    const t = this.colors();
    const label = { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" }[status];
    const mark = h_flex().id("focus-panel-status").flex_none().items_center().justify_center().tooltip(label);
    // Use the host's own asset and native animation, just like its pane/tab chrome.
    if (status === "working") return mark.child(svg("mods/workspace-chrome/spinner.svg")
      .id("focus-status-spinner").size(12).flex_none().text_color(t.working).spin(900));
    if (status === "blocked") return mark.h(18).px(6).rounded(5).bg(t.blocked + "26")
      .text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you");
    return mark.child(div().size(6).rounded_full()
      .when(status === "done", node => node.bg(t.done))
      .when(status === "idle", node => node.border(1.5).border_color(t.idle ?? t.dim)));
  }
  renderZoomFooter() {
    // Dialogs outlive layout switches. This copy lives inside the dialog, so
    // it can react and close even after the board's toolbar is unmounted.
    if (!checking() && shared("layout") !== MOD) {
      this.attempt(() => this.restoreZoom(this.options().overlay));
      return div().size_full();
    }
    const status = this.options().mode === "overview" ? null : this.terminalStatus(this.options().terminal);
    return h_flex().id("focus-zoom-footer").size_full().min_w(0).items_center().gap(10).px(8)
      .bg(this.colors().background).text_color(this.colors().foreground).text_size(11)
      .when(Boolean(status) && status !== "idle", node => node.child(this.statusMark(status)))
      .child(div().flex_1().truncate().child(this.options().title || this.options().terminal || "Panel"))
      .child(this.button("focus-zoom-restore", this.options().mode === "overview" ? "Restore · Ctrl+Alt+." : "Restore · Ctrl+Alt+F", (_event, cx) =>
        this.attempt(() => this.restoreZoom(this.options().overlay), cx)));
  }
  leave() {
    this.movedCell = null;
    this.saveFocus();
    this.restoreZoom();
    this.close();
    const previous = shared("focus-view.return-layout");
    run("layout.switch", { name: typeof previous === "string" && layouts().includes(previous) && previous !== MOD ? previous : "main" });
  }
  renderLaunch() {
    // mod.open is just the entry point; init switches immediately, no dialog.
    return div().size_full().bg(this.colors().background);
  }
  remember(terminal) {
    if (!terminal || checking()) return;
    const recent = shared(RECENT_KEY);
    const history = Array.isArray(recent) ? recent.filter(value => typeof value === "string") : [];
    if (history[0] !== terminal) setShared(RECENT_KEY, [terminal, ...history.filter(value => value !== terminal)].slice(0, 128));
  }
  syncFocusBorder() {
    if (checking() || shared("layout") !== MOD || !appWindow()?.visible) return;
    const original = layout();
    if (original?.id !== ROOT) return;
    const recovering = cells(original).find(cell => cell.id === shared(CELL_KEY) && cell.children?.length === 1);
    const active = recovering?.id ?? this.activeCell(original)?.id;
    const border = cell => cell.id === active ? ACTIVE_BORDER : { width: ACTIVE_BORDER.width, color: "border" };
    const upgradeFold = cells(original).some(cell => isFolded(cell) &&
      (cell.size?.px !== 26 || cell.min !== 26 || cell.max !== 26 || !foldAxis(cell) ||
       (foldAxis(cell) === "row" && cell.children?.some(child => child.content?.props?.role === "cell" && child.size))));
    if (!upgradeFold && !cells(original).some(cell => cell.radius !== PANEL_RADIUS || cell.border?.color !== border(cell).color || cell.border?.width !== border(cell).width || cell.focus?.border?.color !== ACTIVE_BORDER.color || cell.focus?.border?.width !== ACTIVE_BORDER.width || cell.children?.[0]?.content?.props?.role === "cell" || cell.children?.some(child => child.content?.props?.role === "cell" && [28, 36].includes(child.size?.px)))) return;
    this.attempt(() => {
      const next = normalizeLayout(original);
      for (const cell of cells(next)) cell.border = { ...border(cell) };
      if (recovering) this.prepareCellFocus(next, recovering.id);
      run("layout.set", { layout: next });
      if (recovering) run(`${MOD}.focus-assignment`);
    });
  }
  revealToolbar(event) {
    if (checking() || shared("layout") !== MOD || shared("focus-view.toolbar-open") || !event.bounds) return;
    const { x, y, width } = event.bounds;
    setShared("focus-view.toolbar-open", true);
    openOverlay({ mod: MOD, props: { role: "toolbar-panel" }, kind: "window", frame: "none",
      at: { x, y }, width, height: 44 });
  }
  hideToolbar(cx) {
    if (this.toolbarClosing) return;
    this.toolbarClosing = true;
    this.toolbarVisible = false;
    cx.notify();
    cx.timer.after(180, () => {
      this.close();
      setShared("focus-view.toolbar-open", false);
    });
  }
  renderToolbar() {
    const zoom = shared(ZOOM_KEY);
    if (!checking() && zoom?.overlay && zoom.mode !== "overview" && !terminals().some(item => item.address === zoom.terminal && item.state === "live")) {
      this.restoreZoom();
    }
    this.syncFocusBorder();
    this.saveFocus();
    this.remember(focused()?.terminal);
    return div().id("focus-toolbar").track_focus(this.handle).size_full().bg(this.colors().chrome)
      .on_mouse_move(event => this.revealToolbar(event));
  }
  renderToolbarPanel() {
    const t = this.colors();
    let count = 0;
    try { count = cells(this.current()).length; } catch {}
    return div().id("focus-toolbar-overlay").relative().size_full().overflow_hidden()
      .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
      .on_hover((hovered, cx) => { if (!hovered) this.hideToolbar(cx); })
      .child(v_flex().id("focus-toolbar-slide").absolute().left(0).top(this.toolbarVisible ? 0 : -44)
        .transition("top", 160).w_full().h(44).min_w(0).bg(t.chrome).px(12).justify_center()
      .child(h_flex().items_center().gap(10).min_w(0)
        .child(div().font_semibold().text_size(14).child("Focus View"))
        .child(div().text_size(11).text_color(t.dim).child(`${count} / ${MAX_CELLS} cells`))
        .child(div().flex_1())
        .child(this.button("focus-grid", "Grid", () => openOverlay({ mod: MOD, props: { role: "grid" }, width: 530, height: 370 })))
        .child(this.button("focus-add-cell", "+ Cell", (_event, cx) => this.change(addCell, cx), count < MAX_CELLS))
        .child(this.button("focus-leave", "Leave focus", () => this.leave())))
      .when(Boolean(this.error), node => node.child(this.errorLine())));
  }
  renderCell() {
    const t = this.colors(); const p = this.options();
    let cell; let count = 0; let side = "right";
    try { const tree = this.current(); cell = findCell(tree, p.cell); count = cells(tree).length; side = titleSide(tree, p.cell); } catch {}
    const selected = cell ? selection(cell) : p.selection;
    const live = selected && terminals().some(terminal => terminal.address === selected.terminal && terminal.state === "live");
    const sourcePane = selected && panes().find(pane => pane.terminal === selected.terminal);
    const tabId = sourcePane?.tab ?? selected?.tabId;
    const sourceSpace = selected && spaces().find(space => space.tabs.some(tab => tab.id === tabId));
    const sourceTab = sourceSpace?.tabs.find(tab => tab.id === tabId);
    const header = cell?.children.find(child => child.content?.props?.role === "cell");
    const sourceTitle = selected ? `${sourceSpace?.name ?? selected.spaceName} / ${sourceTab?.name ?? selected.tabName} · ${selected.terminal}${live ? "" : " · unavailable"}` : "Empty cell";
    const title = header?.content.props.name || sourceTitle;
    if (isFolded(cell)) {
      const vertical = foldAxis(cell) === 'row';
      const label = vertical ? this.loadFoldLabel(title) : null;
      return v_flex().id("focus-cell-folded").size_full().min_w(0).min_h(0).items_center().justify_center().overflow_hidden()
        .bg(t.background).cursor_pointer().tooltip(`Expand ${title}`)
        .on_click((_event, cx) => this.change(tree => toggleFoldCell(tree, p.cell), cx))
        .when(vertical, node => node.child(div().id("focus-cell-folded-name").flex_none().w(18).h(label.length)
          .when(label.ready, name => name.child(svg(label.path).w(18).h(label.length).text_color(t.foreground)))))
        .when(!vertical, node => node.child(div().id("focus-cell-folded-name").min_w(0).truncate().text_size(11).text_color(t.foreground).child(title)));
    }
    const active = cell && this.activeCell()?.id === cell.id;
    const status = this.terminalStatus(selected?.terminal);
    const background = t.background;
    const tabs = cell ? panelTabs(cell) : [];
    const indicatorWidth = tabs.length > 1 ? tabs.length * 7 + (tabs.length - 1) * 4 : 0;
    const indicators = h_flex().id("focus-tab-indicators").flex_none().w(indicatorWidth).items_center().gap(4)
      .children(tabs.map((_tab, index) => div().id(`focus-tab-${index}`).w(7).flex_none().text_center().text_size(7)
        .text_color(active ? ACTIVE_BORDER.color : t.foreground).opacity(active ? 1 : 0.55)
        .cursor_pointer().on_mouse_down("left", (_event, cx) => cx.stop_propagation())
        .on_click(() => this.cycleTab(index - activeTab(cell), p.cell))
        .child(index === activeTab(cell) ? "●" : "○")));
    const titleGroup = h_flex().id("focus-cell-title-wrap").min_w(0).px(6)
      .child(h_flex().id("focus-cell-title-cluster").min_w(0).items_center().gap(6)
        .when(!this.headerHovered && indicatorWidth > 0 && side === "right", node => node.child(indicators))
        .child(div().id("focus-cell-title").min_w(0).px(6).py(1).rounded(3).bg("#80808026").truncate()
          .font_family(settings().font_family ?? "JetBrains Mono").font_weight(700)
          .text_size(11).text_color(active ? ACTIVE_BORDER.color : t.foreground).opacity(active ? 1 : 0.55)
          .child(this.headerHovered ? sourceTitle : title))
        .when(!this.headerHovered && indicatorWidth > 0 && side === "left", node => node.child(indicators)));
    const controls = h_flex().id("focus-cell-controls").flex_none().items_center().gap(4).bg(background)
      .when(Boolean(this.headerHovered) && indicatorWidth > 0, node => node.child(indicators))
      .children(SPLITS.map(({ id, direction, icon, label }) =>
        this.button(`focus-split-${id}`, svg(`mods/focus-view/icons/${icon}.svg`).size(14)
          .text_color(count >= MAX_CELLS ? t.dim : this.splitHovered === id ? ACTIVE_BORDER.color : t.foreground),
          (_event, cx) => this.change(tree => splitCell(tree, p.cell, direction), cx), count < MAX_CELLS).tooltip(label)
          .on_hover((hovered, cx) => { this.splitHovered = hovered ? id : null; cx.notify(); })));
    const sourceControls = h_flex().id("focus-cell-source-controls").min_w(0).items_center().gap(4).bg(background)
      .when(Boolean(this.headerHovered), node => node.child(titleGroup))
      .child(this.button("focus-replace", selected ? "Replace" : "+ Add", () => this.picker(p.cell)))
      .child(this.button("focus-fold", "▾", (_event, cx) => this.change(tree => toggleFoldCell(tree, p.cell), cx)).tooltip("Fold cell"))
      .child(this.button("focus-cell-menu", "…", () => openOverlay({ mod: MOD, props: { role: "cell-menu", cell: p.cell }, width: 490, height: 550 })));
    // Equal-width side lanes keep status centered, independent of title length.
    const lane = (position, hasTitle) => h_flex().id(`focus-footer-${position}`).flex_1().min_w(0).overflow_hidden().items_center()
      .when(position === "right", node => node.justify_end())
      .when(hasTitle && !this.headerHovered, node => node.child(titleGroup))
      .when(!hasTitle && Boolean(this.headerHovered), node => node.child(sourceControls))
      .when(hasTitle && Boolean(this.headerHovered), node => node.child(controls));
    return v_flex().id("focus-cell-header").track_focus(this.handle).size_full().min_w(0).bg(background).px(6).justify_center()
      .on_hover((hovered, cx) => { this.headerHovered = hovered; if (!hovered) this.splitHovered = null; cx.notify(); })
      .on_mouse_down("left", () => this.focusCell(p.cell))
      .child(h_flex().items_center().min_w(0).w_full().h_full()
        .child(lane("left", side === "left"))
        .child(h_flex().id("focus-footer-center").flex_none().items_center().justify_center()
          .when(Boolean(status) && status !== "idle", node => node.child(this.statusMark(status))))
        .child(lane("right", side === "right")))
      .when(Boolean(this.error), node => node.child(this.errorLine()));
  }
  renderEmpty() {
    const t = this.colors();
    this.activeCell();
    return v_flex().id("focus-empty-cell").track_focus(this.handle).size_full().min_w(0).min_h(0).items_center().justify_center().gap(12).bg(t.background).p(12)
      .on_mouse_down("left", () => this.focusCell(this.options().cell))
      .child(div().font_semibold().text_size(15).text_color(t.foreground).child("Bring your work here"))
      .child(div().text_size(11).text_color(t.dim).child("Any space. Any tab’s terminal."))
      .child(this.button("focus-add", "+ Add", () => this.picker(this.options().cell), true, true));
  }
  renderCellMenu() {
    const id = this.options().cell;
    const choose = (transform, cx) => this.change(transform, cx, true);
    return this.dialog("Organize this cell", "These actions only change this view. The source terminal keeps running.")
      .child(this.button("focus-menu-fold", isFolded(findCell(this.current(), id)) ? "Expand cell" : "Fold cell", (_event, cx) => choose(tree => toggleFoldCell(tree, id), cx)))
      .child(this.button("focus-rename", "Rename", () => {
        this.close();
        openOverlay({ mod: MOD, props: { role: "rename", cell: id }, width: 490, height: 240 });
      }))
      .child(this.button("focus-add-tab", "Add tab", (_event, cx) => {
        choose(tree => addTab(tree, id), cx);
        if (!this.error) {
          setShared("focus-view.active-cell", id);
          this.picker(id);
        }
      }))
      .child(this.button("focus-remove-tab", "Remove tab · keep terminal running", (_event, cx) => {
        this.closePanelTab(id, cx);
      }))
      .children(SPLITS.map(split => this.button(`focus-menu-${split.id}`, split.label,
        (_event, cx) => choose(tree => splitCell(tree, id, split.direction), cx), cells(this.current()).length < MAX_CELLS)))
      .child(this.button("focus-clear", "Clear terminal · keep cell", (_event, cx) => choose(tree => assignCell(tree, id, null), cx)))
      .child(this.button("focus-remove", "Remove cell · collapse subdivision", (_event, cx) => choose(tree => removeCell(tree, id), cx)))
      .child(this.errorLine());
  }

  rename(cx) {
    this.change(tree => renameCell(tree, this.options().cell, this.input.value()), cx, true);
  }
  renderRename() {
    const t = this.colors();
    return this.dialog("Rename panel", "Only changes this Focus View panel. Leave blank to use its default name.")
      .child(h_flex().h(36).flex_none().px(10).items_center().bg(t.input).rounded(6).border_1().border_color(t.accent)
        .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(this.errorLine())
      .child(h_flex().gap(8)
        .child(this.button("focus-rename-cancel", "Cancel", () => this.close()))
        .child(this.button("focus-rename-save", "Save", (_event, cx) => this.rename(cx), true, true)));
  }

  entries(filter = this.filter) {
    const allTerminals = terminals();
    const groups = catalog(spaces(), panes(), allTerminals, filter);
    const recent = shared(RECENT_KEY);
    const history = Array.isArray(recent) ? recent : [];
    const current = focused()?.terminal;
    const order = new Map([current, ...history].filter(Boolean).map((address, index) => [address, index]).reverse());
    const created = new Map(allTerminals.map(terminal => [terminal.address, Number(terminal.created_ms) || 0]));
    return groups.flatMap(group => group.choices.length
      ? group.choices.map(choice => ({ ...group, choice }))
      : [{ ...group, choice: null }]).sort((a, b) => {
        const rank = entry => order.get(entry.choice?.terminal) ?? Infinity;
        return (rank(a) - rank(b)) || ((created.get(b.choice?.terminal) || 0) - (created.get(a.choice?.terminal) || 0));
      });
  }
  newTerminalSpace() {
    const cell = findCell(this.current(), this.options().cell);
    if (!cell) return null;
    const first = panelTabs(cell).find(Boolean);
    return first ? spaces().find(space => space.tabs.some(tab => tab.id === first.tabId))
      : spaces().find(space => space.active);
  }
  pickerEntries() {
    return [{ newTerminal: true }, ...this.entries()];
  }
  createTerminal(cx) {
    this.attempt(() => {
      const space = this.newTerminalSpace();
      if (!space) throw new Error("The cell's project is unavailable");
      const cell = findCell(this.current(), this.options().cell);
      const target = activeTab(cell);
      const original = selection(cell)?.terminal;
      const before = new Set(space.tabs.map(tab => tab.id));
      this.creatingTerminal = true;
      run("tab.new", { space: space.id, focus: false });
      let tries = 0;
      const attach = timerCx => {
        if (this.pickerClosed) return;
        try {
          const project = spaces().find(item => item.id === space.id);
          const added = project?.tabs.filter(tab => !before.has(tab.id)) ?? [];
          if (added.length > 1) throw new Error("Multiple new tabs found; select the new terminal below");
          const entry = this.entries("").find(item => item.space.id === space.id && item.tab.id === added[0]?.id && item.choice && !this.disabledReason(item));
          if (entry) {
            const current = findCell(this.current(), this.options().cell);
            if (!current || activeTab(current) !== target || selection(current)?.terminal !== original) throw new Error("The cell changed; select the new terminal below");
            this.creatingTerminal = false;
            this.choose(entry, timerCx);
          } else if (++tries < 100) this.after(100, attach);
          else throw new Error("New terminal unavailable; refresh or select it below when ready");
        } catch (error) {
          this.creatingTerminal = false;
          this.error = String(error?.message ?? error);
          timerCx.notify();
        }
      };
      this.after(0, attach);
    }, cx);
  }
  disabledReason(entry) {
    if (entry?.newTerminal) {
      if (this.creatingTerminal) return "Creating terminal…";
      try { return this.newTerminalSpace() ? "" : "The cell's project is unavailable"; }
      catch { return "Focus View is no longer active"; }
    }
    if (!entry?.choice) return "No terminal panes · native mod panes cannot be embedded";
    if (entry.choice.unavailable || !terminals().some(terminal => terminal.address === entry.choice.terminal && terminal.state === "live")) return "Terminal unavailable / machine disconnected";
    let used = [];
    try { used = cells(this.current()).flatMap(cell => panelTabs(cell).filter((value, index) => value && (cell.id !== this.options().cell || index !== activeTab(cell)))); } catch { return "Focus View is no longer active"; }
    if (used.some(selected => selected.terminal === entry.choice.terminal)) return "Already in this view";
    return "";
  }
  prepareCellFocus(tree, id) {
    const cell = findCell(tree, id);
    const pending = { cell: id, terminal: selection(cell)?.terminal ?? null,
      token: `${this.focusOwner}-${this.tabFocusSequence = (this.tabFocusSequence ?? 0) + 1}` };
    cell.border = { ...ACTIVE_BORDER };
    setShared(CELL_KEY, id);
    setShared(EMPTY_KEY, null);
    setShared(TAB_FOCUS_KEY, pending);
    setShared(ACTIVE_KEY, pending.terminal);
    return pending;
  }
  closePanelTab(id, cx) {
    let pending;
    this.change(tree => {
      const next = removeTab(tree, id);
      pending = this.prepareCellFocus(next, id);
      return next;
    }, cx, true);
    if (!this.error) {
      run(`${MOD}.focus-assignment`);
      if (pending.terminal) run("pane.focus", { terminal: pending.terminal });
    }
  }
  finishAssignmentFocus() {
    // This runs on the persistent toolbar, never on the dismissed picker.
    const pending = shared(TAB_FOCUS_KEY);
    if (!pending) return;
    this.afterMount(() => {
      if (shared(TAB_FOCUS_KEY)?.token !== pending.token) return;
      this.attempt(() => {
        if (shared("layout") !== MOD || !appWindow()?.visible || shared(ZOOM_KEY)?.overlay) return;
        const cell = findCell(this.current(), pending.cell);
        if (!cell || (selection(cell)?.terminal ?? null) !== pending.terminal) return;
        this.focusCell(pending.cell);
      });
      if (shared(TAB_FOCUS_KEY)?.token === pending.token) setShared(TAB_FOCUS_KEY, null);
    });
  }
  choose(entry, cx) {
    if (!entry || this.creatingTerminal || this.assigningTerminal) return;
    const reason = this.disabledReason(entry);
    if (reason) { this.error = reason; cx?.notify(); return; }
    if (entry.newTerminal) return this.createTerminal(cx);
    const pending = { cell: this.options().cell, terminal: entry.choice.terminal,
      token: `${this.focusOwner}-${this.tabFocusSequence = (this.tabFocusSequence ?? 0) + 1}` };
    this.change(tree => {
      const next = assignCell(tree, pending.cell, entry.choice);
      // Keep the intended cell active while the old keyboard target is
      // unmounted, so toolbar renders do not save stale focus or borders.
      findCell(next, pending.cell).border = { ...ACTIVE_BORDER };
      setShared(CELL_KEY, pending.cell);
      setShared(EMPTY_KEY, null);
      setShared(TAB_FOCUS_KEY, pending);
      return next;
    }, cx);
    if (!this.error) {
      this.assigningTerminal = true;
      this.assignmentToken = pending.token;
      this.remember(entry.choice.terminal);
      setShared(ACTIVE_KEY, entry.choice.terminal);
      // Mount the destination behind the still-open picker first. This is a
      // short grace period, not a native readiness guarantee.
      this.after(150, timerCx => {
        this.assigningTerminal = false;
        if (this.pickerClosed || this.assignmentToken !== pending.token) return;
        this.attempt(() => {
          if (shared("layout") !== MOD || selection(findCell(this.current(), pending.cell))?.terminal !== pending.terminal) {
            setShared(TAB_FOCUS_KEY, null);
            return;
          }
          if (!terminals().some(item => item.address === pending.terminal && item.state === "live")) {
            setShared(TAB_FOCUS_KEY, null);
            throw new Error("Terminal unavailable; choose another terminal");
          }
          // Reestablish the handoff if intervening focus updates cleared it.
          setShared(CELL_KEY, pending.cell);
          setShared(TAB_FOCUS_KEY, pending);
          this.close();
          // Queue directly: no picker-owned callback should survive closure.
          run(`${MOD}.focus-assignment`);
          run("pane.focus", { terminal: pending.terminal });
        }, timerCx);
      });
    }
  }
  move(delta, cx) {
    const entries = this.pickerEntries();
    if (!entries.length) return;
    this.at = (this.at + delta + entries.length) % entries.length;
    this.page = Math.floor(this.at / PAGE_SIZE); cx.notify();
  }
  previewLines(terminal) {
    if (!terminal) return null;
    try {
      const info = terminalRows(terminal, 0, 0);
      if (!info) return null;
      const snapshot = terminalRows(terminal, Math.max(0, info.total - 20), 20);
      return snapshot?.rows.map(row => row.cells.map(cell => cell.text).join("")) ?? null;
    } catch { return null; }
  }
  renderPreview(entry) {
    const t = this.colors();
    if (entry?.newTerminal) return v_flex().id("focus-preview").flex_1().p(12).gap(8).bg(t.background).rounded(6)
      .child(div().font_semibold().child("New Terminal"))
      .child(div().child("Open a new terminal in the project of this cell group's first tab."))
      .child(div().text_color(t.muted).child(this.newTerminalSpace()?.name || "Project unavailable"));
    const choice = entry?.choice;
    const lines = this.previewLines(choice?.terminal);
    return v_flex().id("focus-preview").flex_1().min_w(0).min_h(0).p(12).gap(8).bg(t.background).rounded(6)
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().font_semibold().child("Terminal preview"))
        .child(this.button("focus-preview-refresh", "Refresh", (_event, cx) => cx.notify())))
      .child(div().text_size(12).font_semibold().child(entry ? `${entry.space.name} / ${entry.tab.name}` : "Select a terminal"))
      .child(div().text_size(11).text_color(t.muted).child(choice?.title || choice?.terminal || "No terminal pane"))
      .child(div().text_size(11).text_color(t.muted).child(choice?.cwd || "Folder unavailable"))
      .child(div().text_size(10).text_color(t.dim).child(choice?.terminal || ""))
      .child(v_flex().id("focus-preview-output").flex_1().min_h(0).min_w(0).overflow_y_scrollbar().gap(2)
        .when(lines !== null, node => node.children(lines.map(line => div().font_family("monospace").text_size(11).whitespace_nowrap().child(line || " "))))
        .when(lines === null, node => node.child(div().text_size(11).text_color(t.muted).child(choice
          ? "Preview unavailable. Herdr can only read output from terminals with an attached view. Open the source tab first, then refresh."
          : "This tab has no terminal to preview."))))
      .child(div().text_size(10).text_color(t.dim).child("Recent output snapshot · hover or ↑ ↓ to preview · Enter to add"));
  }
  renderPicker() {
    const t = this.colors(); const entries = this.pickerEntries();
    this.at = Math.max(0, Math.min(this.at, entries.length - 1));
    const pages = Math.max(1, Math.ceil(entries.length / PAGE_SIZE));
    this.page = Math.min(this.page, pages - 1);
    const shown = entries.slice(this.page * PAGE_SIZE, (this.page + 1) * PAGE_SIZE);
    return this.dialog("Add a terminal from any tab", "Live terminals, not snapshots. A multi-pane tab lists each terminal separately; its original splits stay unchanged.")
      .on_key_down((event, cx) => {
        if (event.key === "escape") return this.close();
        if (event.key === "down" || event.key === "up") {
          this.move(event.key === "down" ? 1 : -1, cx); cx.stop_propagation();
        }
      })
      .child(h_flex().h(36).flex_none().px(10).items_center().bg(t.input).rounded(6).border_1().border_color(t.accent)
        .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(h_flex().flex_1().min_h(0).gap(12)
        .child(v_flex().id("focus-results").w(440).flex_none().min_h(0).overflow_y_scrollbar().gap(5)
        .when(!shown.length, node => node.child(div().py(25).text_color(t.muted).child("No matching tabs or terminals.")))
        .children(shown.map((entry, index) => {
          const position = this.page * PAGE_SIZE + index;
          const reason = this.disabledReason(entry);
          const on = position === this.at;
          return v_flex().id(`focus-result-${position}`).px(10).py(9).gap(3).rounded(5)
            .bg(on ? t.selected : t.surface).text_color(reason ? t.dim : t.foreground)
            .on_hover((hovered, cx) => { if (hovered && this.at !== position) { this.at = position; cx.notify(); } })
            .when(!reason, node => node.cursor_pointer().hover(style => style.bg(t.hover)).on_click((_event, cx) => this.choose(entry, cx)))
            .child(div().text_size(12).font_semibold().child(entry.newTerminal ? "New Terminal" : `${entry.space.name} / ${entry.tab.name}${entry.space.machine ? ` · ${entry.space.machine}` : ""}`))
            .child(div().text_size(11).truncate().text_color(t.muted).child(reason || (entry.newTerminal ? "Create in this cell group's project" : `${entry.choice.title || entry.choice.terminal} · ${entry.choice.terminal}${entry.choice.cwd ? ` · ${entry.choice.cwd}` : ""}`)));
        })))
        .child(this.renderPreview(entries[this.at])))
      .child(this.errorLine())
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().text_size(10).text_color(t.dim).child(`${entries.length} results · Recent first · ${this.page + 1}/${pages} · ↑ ↓ Enter to choose`))
        .child(this.button("focus-page-prev", "Previous", (_event, cx) => { this.page--; this.at = this.page * PAGE_SIZE; cx.notify(); }, this.page > 0))
        .child(this.button("focus-page-next", "Next", (_event, cx) => { this.page++; this.at = this.page * PAGE_SIZE; cx.notify(); }, this.page < pages - 1)));
  }
  pendingAttention() {
    const live = new Set(terminals().filter(item => item.state === "live").map(item => item.address));
    return attentionQueue(this.current(), agents().filter(agent => live.has(agent.address)), shared(ATTENTION_KEY) ?? {});
  }
  actionEnabled(label) {
    if (label === "Move" && this.actionMenu === "tabs") return cells(this.current()).length > 1;
    return !label?.startsWith("Focus on next") || this.pendingAttention().length > 0;
  }
  setActionMenu(menu, cx) {
    this.actionMenu = menu;
    this.movingCell = null;
    this.searching = false;
    this.filter = "";
    this.at = 0;
    this.input = InputState.new({ placeholder: "Search actions…" });
    this.input.on("change", (_event, cx) => {
      this.filter = this.input.value(); this.at = 0; cx.notify();
    });
    this.input.on("submit", (_event, cx) => this.chooseAction(this.actionEntries()[this.at], cx));
    this.handle.focus();
    cx?.notify();
  }
  actionEntries() {
    // Attention always leads; Exit always ends the root list.
    return (this.actionMenu === "tabs" ? ["New Tab", "Move left", "Move", "Move right", "Close"] : this.actionMenu === "cell" ? ["Replace", "Rename", "Move"] : [`Focus on next (${this.pendingAttention().length})`, "Overview", "Tabs", "Cell", "Exit"])
      .filter(label => label.toLowerCase().includes(this.filter.toLowerCase()));
  }
  chooseAction(label, cx) {
    if (!this.actionEnabled(label)) return;
    if (label?.startsWith("Focus on next")) {
      this.movedCell = null;
      this.close();
      run(`${MOD}.focus-attention`);
    } else if (label === "Overview") {
      const cell = this.activeCell() ?? findCell(this.current(), this.options().cell);
      this.close();
      openOverlay({ mod: MOD, kind: "window", props: { role: "layout-overview", cell: cell?.id }, width: 1100, height: 760 });
    } else if (label === "Move" && this.actionMenu === "tabs") {
      const cell = findCell(this.current(), this.options().cell) ?? this.activeCell() ?? findCell(this.current(), shared(CELL_KEY));
      if (!cell) return;
      this.moveTabSource = cell.id;
      this.at = 0;
      this.searching = false;
      this.handle.focus();
      cx?.notify();
    } else if (actionInfo(label).menu) this.setActionMenu(actionInfo(label).menu, cx);
    else if (label === "Rename") {
      const cell = findCell(this.current(), this.options().cell) ?? this.activeCell() ?? findCell(this.current(), shared(CELL_KEY));
      if (!cell) return;
      this.movedCell = null;
      this.close();
      openOverlay({ mod: MOD, props: { role: "rename", cell: cell.id }, width: 490, height: 240 });
    }
    else if (label === "Replace" || label === "Move") {
      const cell = findCell(this.current(), this.options().cell) ?? this.activeCell() ?? findCell(this.current(), shared(CELL_KEY));
      if (!cell) return;
      if (label === "Replace") {
        this.movedCell = null;
        this.close();
        this.picker(cell.id);
      } else {
        this.movingCell = cell.id;
        this.searching = false;
        this.handle.focus();
        cx?.notify();
      }
    }
    else if (label === "Move left" || label === "Move right") {
      const cell = findCell(this.current(), this.options().cell) ?? this.activeCell() ?? findCell(this.current(), shared(CELL_KEY));
      if (!cell) return;
      this.change(tree => moveTab(tree, cell.id, label === "Move left" ? -1 : 1), cx);
      this.handle.focus();
    }
    else if (label === "Close") {
      const cell = findCell(this.current(), this.options().cell) ?? this.activeCell() ?? findCell(this.current(), shared(CELL_KEY));
      if (!cell) return;
      this.closeTabCell = cell.id;
      this.confirmYes = true;
      this.searching = false;
      this.handle.focus();
      cx?.notify();
    }
    else if (label === "Exit") this.leave();
    else if (label === "New Tab") {
      this.movedCell = null;
      const cell = findCell(this.current(), this.options().cell) ?? this.activeCell() ?? findCell(this.current(), shared(CELL_KEY));
      if (!cell) return;
      this.change(tree => addTab(tree, cell.id), null, true);
      if (!this.error) {
        setShared(CELL_KEY, cell.id);
        this.picker(cell.id);
      }
    }
  }
  renderMoveTab() {
    const destinations = cells(this.current()).filter(cell => cell.id !== this.moveTabSource);
    this.at = Math.max(0, Math.min(this.at, destinations.length - 1));
    const back = cx => {
      this.moveTabSource = null;
      this.setActionMenu("tabs", cx);
    };
    const choose = (cell, cx) => {
      if (!cell) return;
      this.change(tree => moveTabToCell(tree, this.moveTabSource, cell.id), cx);
      if (!this.error) {
        this.movedCell = cell.id;
        setShared(CELL_KEY, cell.id);
        this.moveTabSource = null;
        this.close();
      }
    };
    return this.dialog("Move tab", "Choose a cell · Appends at the end and selects the moved tab.")
      .on_key_down((event, cx) => {
        if (event.key === "escape") back(cx);
        else if (event.key === "enter") choose(destinations[this.at], cx);
        else if (["j", "k", "down", "up"].includes(event.key)) {
          this.at = Math.max(0, Math.min(destinations.length - 1, this.at + (["j", "down"].includes(event.key) ? 1 : -1)));
          cx.notify();
        } else if (event.key === "q" && event.modifiers?.control) this.leave();
        else return;
        cx.stop_propagation();
      })
      .child(v_flex().flex_1().min_h(0).overflow_y_scrollbar().gap(4)
        .children(destinations.map((cell, index) => {
          const name = cell.children.find(child => child.content?.props?.role === "cell")?.content.props.name;
          const tab = selection(cell);
          const number = cells(this.current()).findIndex(item => item.id === cell.id) + 1;
          return this.button(`focus-move-tab-${cell.id}`, `Cell ${number} · ${name || tab?.tabName || "Empty"}`, (_event, cx) => choose(cell, cx), true, index === this.at);
        })))
      .child(this.button("focus-move-tab-cancel", "Cancel", (_event, cx) => back(cx)))
      .child(this.errorLine());
  }
  renderCloseTab() {
    const back = cx => {
      this.closeTabCell = null;
      this.setActionMenu("tabs", cx);
    };
    const confirm = cx => {
      if (this.confirmYes) this.closePanelTab(this.closeTabCell, cx);
      else back(cx);
    };
    return this.dialog("Close this tab?", "Remove the current Focus View tab. The source terminal keeps running.")
      .on_key_down((event, cx) => {
        if (event.key === "escape") back(cx);
        else if (event.key === "enter") confirm(cx);
        else if (["left", "right", "tab", "h", "l"].includes(event.key)) {
          this.confirmYes = !this.confirmYes; cx.notify();
        } else return;
        cx.stop_propagation();
      })
      .child(h_flex().gap(8)
        .child(this.button("focus-close-tab-yes", "Yes", (_event, cx) => {
          this.confirmYes = true; confirm(cx);
        }, true, this.confirmYes))
        .child(this.button("focus-close-tab-no", "No", (_event, cx) => back(cx), true, !this.confirmYes)))
      .child(this.errorLine());
  }
  renderTabMap() {
    const t = this.colors();
    const cell = findCell(this.current(), this.options().cell) ?? this.activeCell() ?? findCell(this.current(), shared(CELL_KEY));
    if (!cell) return null;
    const tabs = panelTabs(cell);
    const active = activeTab(cell);
    return v_flex().id("focus-tab-map").flex_none().mx(24).p(12).gap(8).items_center().rounded(6)
      .border_1().border_color(t.muted).bg(t.popover)
      .child(div().text_size(10).text_color(t.muted).child(`Tabs · ${active + 1} of ${tabs.length}`))
      .child(h_flex().id("focus-tab-map-squares").w_full().items_center().justify_center().gap(6)
        .children(tabs.map((_tab, index) => div().id(`focus-tab-map-${index}`).flex_none()
          .size(Math.max(2, Math.min(24, Math.floor(324 / tabs.length) - 6))).rounded(2)
          .border_1().border_color(index === active ? t.accent : t.muted)
          .bg(index === active ? t.accent : t.popover)
          .tooltip(`Tab ${index + 1}${index === active ? " (current)" : ""}`))));
  }
  focusActions() {
    if (this.pickerClosed || this.options().role !== "actions" || checking() ||
        shared(ACTIONS_OWNER_KEY) !== this.focusOwner || shared("layout") !== MOD ||
        !appWindow()?.visible || shared(ZOOM_KEY)?.overlay) return;
    if (this.searching) this.input.focus();
    else this.handle.focus();
  }
  restoreActionsFocus() {
    const request = shared(ACTIONS_FOCUS_KEY);
    if (this.pickerClosed || request?.owner !== this.focusOwner ||
        shared(ACTIONS_OWNER_KEY) !== this.focusOwner || this.actionsFocusToken === request.token) return;
    this.actionsFocusToken = request.token;
    this.afterMount(() => {
      // A newer handoff or a replacement/closed window invalidates this work.
      if (shared(ACTIONS_FOCUS_KEY)?.token !== request.token ||
          shared(ACTIONS_OWNER_KEY) !== this.focusOwner) return;
      setShared(ACTIONS_FOCUS_KEY, null);
      this.focusActions();
    });
  }
  renderActions() {
    this.restoreActionsFocus();
    if (this.moveTabSource) return this.renderMoveTab();
    if (this.closeTabCell) return this.renderCloseTab();
    const t = this.colors();
    const entries = this.actionEntries();
    this.at = Math.max(0, Math.min(this.at, entries.length - 1));
    if (!this.actionEnabled(entries[this.at])) {
      const enabled = entries.findIndex(label => this.actionEnabled(label));
      if (enabled >= 0) this.at = enabled;
    }
    return v_flex().id("focus-actions").track_focus(this.handle).size_full().gap(16)
      .text_color(t.foreground).text_size(12)
      .on_key_down((event, cx) => {
        const key = event.key;
        if (key === "q" && event.modifiers?.control) {
          this.leave();
        } else if (this.movingCell) {
          if (key === "escape" || key === "enter") this.setActionMenu("cell", cx);
          else {
            const direction = { h: "left", j: "down", k: "up", l: "right" }[key.toLowerCase()];
            if (!event.modifiers?.shift || !direction) return;
            const id = this.movingCell;
            this.change(tree => moveCell(tree, id, direction), cx);
            if (!this.error) {
              this.movedCell = id;
              setShared(CELL_KEY, id);
            }
            this.handle.focus();
          }
        } else if (key === "escape") {
          if (this.searching) { this.searching = false; this.handle.focus(); cx.notify(); }
          else if (this.actionMenu) this.setActionMenu(null, cx);
          else this.close();
        } else if (!this.searching && entries.some(label => actionInfo(label).key === key)) {
          this.chooseAction(entries.find(label => actionInfo(label).key === key), cx);
        } else if (!this.searching && key === "/") {
          this.searching = true; this.input.focus(); cx.notify();
        } else if (key === "down" || key === "up" || (!this.searching && (key === "j" || key === "k"))) {
          const delta = key === "down" || key === "j" ? 1 : -1;
          for (let index = this.at + delta; index >= 0 && index < entries.length; index += delta) {
            if (this.actionEnabled(entries[index])) { this.at = index; break; }
          }
          cx.notify();
        } else if (!this.searching && key === "enter") {
          this.chooseAction(entries[this.at], cx);
        } else return;
        cx.stop_propagation();
      })
      .child(v_flex().id("focus-actions-card").flex_1().min_h(0).p(12).gap(4).rounded(6).border_1().border_color(t.muted).bg(t.popover)
      .when(!!this.actionMenu, node => node.child(div().px(8).py(6).font_semibold().child(this.actionMenu === "tabs" ? "Tabs" : "Cell")))
      .when(!!this.movingCell, node => node.child(div().px(8).py(6).child("Move cell · Shift+h/j/k/l · Enter/Esc back")))
      .when(this.searching, node => node.child(div().h(30).px(8).bg(t.input)
        .child(Input.new(this.input).size_full().text_size(12).text_color(t.foreground))))
      .children((this.movingCell ? [] : entries).map((label, index) => div().id(`focus-action-${index}`).px(8).py(6).rounded(4)
        .bg(index === this.at && this.actionEnabled(label) ? t.selected : t.popover)
        .text_color(this.actionEnabled(label) ? t.foreground : t.dim)
        .when(this.actionEnabled(label), node => node.cursor_pointer().on_click((_event, cx) => this.chooseAction(label, cx)))
        .child(h_flex().items_center()
          .child(h_flex().flex_1().items_center().gap(6)
            .child(div().id(`focus-action-indicator-${index}`).flex_none()
              .child(svg(`mods/focus-view/icons/${actionInfo(label).icon}.svg`).size(14)
                .text_color(this.actionEnabled(label) ? t.muted : t.dim)))
            .child(div().id(`focus-action-label-${index}`).child(actionInfo(label).menu ? `[${label}]` : `${label} ...`)))
          .child(div().text_color(this.actionEnabled(label) ? t.muted : t.dim).child(actionInfo(label).key === "Ctrl+Q" ? "Ctrl+Q" : actionInfo(label).key.toUpperCase())))))
      .when(!entries.length, node => node.child(div().px(8).py(6).text_color(t.muted).child("No matching actions")))
      .child(this.errorLine())
      .child(div().px(8).py(6).text_size(10).text_color(t.dim)
        .child(this.movingCell ? "Shift+h/j/k/l move · Enter/Esc back to Cell" : this.searching ? "Type to filter · Esc navigation" : `j/k navigate · / search · Enter select · Esc ${this.actionMenu ? "back" : "close"}`)))
      .when(this.actionMenu === "tabs", node => node.child(this.renderTabMap()));
  }
  overviewChange(transform, cx, selected = this.overviewSelected) {
    const before = this.current();
    let next;
    this.change(tree => { next = transform(tree); return next; }, cx);
    if (!this.error && JSON.stringify(next) !== JSON.stringify(before)) {
      // Host commands are queued; layout() still contains the old snapshot here.
      this.overviewUndo.push({ before, after: JSON.stringify(next), selected: this.overviewSelected });
      this.overviewSelected = selected;
      this.movedCell = selected;
      setShared(CELL_KEY, selected);
    }
    this.overviewArmed = false;
    this.overviewDrag = null;
    this.handle.focus();
  }
  overviewDrop(source, target, cx) {
    if (!source || source === target) return;
    const mode = this.overviewMode;
    this.overviewChange(tree => mode === "merge" ? mergeCells(tree, source, target)
      : mode === "swap" ? swapCells(tree, source, target)
      : relocateCell(tree, source, target, mode), cx, mode === "merge" ? target : source);
  }
  overviewGroupDrop(groupId, index, cx) {
    const source = this.overviewDrag ?? (this.overviewArmed ? this.overviewSelected : null);
    if (!source) return;
    this.overviewChange(tree => moveCellToGroup(tree, source, groupId, index), cx, source);
  }
  undoOverview(cx) {
    const entry = this.overviewUndo.at(-1);
    if (!entry) return;
    if (JSON.stringify(this.current()) !== entry.after) {
      this.error = "The layout changed outside Overview. Undo is no longer safe; make a new edit first.";
      cx.notify();
      return;
    }
    this.change(() => entry.before, cx);
    if (!this.error) {
      this.overviewUndo.pop();
      this.overviewSelected = entry.selected;
      this.movedCell = entry.selected;
      setShared(CELL_KEY, entry.selected);
    }
    this.handle.focus();
  }
  renderLayoutOverview() {
    const t = this.colors();
    const tree = this.current();
    const entries = cells(tree);
    if (this.overviewSelected && !findCell(tree, this.overviewSelected)) {
      this.overviewSelected = null;
      this.overviewArmed = false;
      this.overviewDrag = null;
    }
    const names = new Map(entries.map((cell, index) => [cell.id, `Tile ${index + 1}`]));
    let groups = 0;
    const groupNames = new Map();
    const ancestors = [];
    const locate = node => {
      if (node.id === this.overviewSelected) return true;
      if (findCell(tree, node.id)) return false;
      ancestors.push(node);
      if (node.children.some(locate)) return true;
      ancestors.pop();
      return false;
    };
    locate(tree.children[1]);
    const parent = ancestors.at(-1);
    const siblingIndex = parent?.children.findIndex(child => child.id === this.overviewSelected) ?? -1;
    const renderNode = (node, path = "Board") => {
      const cell = findCell(tree, node.id);
      if (cell) {
        const header = cell.children.find(child => child.content?.props?.role === "cell").content.props;
        const selected = cell.id === this.overviewSelected;
        const target = this.overviewHover === cell.id && !!this.overviewDrag && this.overviewDrag !== cell.id;
        return v_flex().id(`focus-overview-tile-${cell.id}`).flex_1().min_w(135).min_h(100).p(10).gap(5).rounded(5)
          .border_1().border_color(selected || target ? t.accent : t.muted).bg(target ? t.selected : selected ? t.hover : t.surface)
          .cursor_pointer().tooltip(`${path} / ${names.get(cell.id)} · Drag onto another tile, or select and choose a destination`)
          .on_hover((hovered, cx) => { this.overviewHover = hovered ? cell.id : null; cx.notify(); })
          .on_mouse_down("left", (_event, cx) => {
            this.overviewDrag = cell.id;
            this.handle.focus(); cx.stop_propagation(); cx.notify();
          })
          .on_mouse_up("left", (_event, cx) => {
            const source = this.overviewDrag;
            this.overviewDrag = null;
            if (source && source !== cell.id) this.overviewDrop(source, cell.id, cx);
            else if (this.overviewArmed && this.overviewSelected !== cell.id) this.overviewDrop(this.overviewSelected, cell.id, cx);
            else {
              this.overviewSelected = this.overviewSelected === cell.id ? null : cell.id;
              this.overviewArmed = false;
              cx.notify();
            }
            cx.stop_propagation();
          })
          .child(div().font_semibold().child(`${names.get(cell.id)}${selected ? " · Selected" : ""}${isFolded(cell) ? " · Folded" : ""}`))
          .when(!!header.name, el => el.child(div().text_size(12).child(header.name)))
          .children(panelTabs(cell).map((tab, index) => div().text_size(11).text_color(index === activeTab(cell) ? t.foreground : t.muted)
            .child(`${index === activeTab(cell) ? "●" : "○"} ${tab ? `${tab.spaceName} / ${tab.tabName} · ${tab.terminal}` : "Empty tab"}`)));
      }
      const label = node.id === "fv-board" ? "Board" : `Group ${++groups}`;
      groupNames.set(node.id, label);
      const axis = node.type === "row" ? "side by side →" : "stacked ↓";
      const dropTarget = (id, index, content) => div().id(id).flex_none().p(4).rounded(3).text_size(10)
        .when(id.startsWith("focus-overview-slot-"), el => el.self_stretch()
          .when(node.type === "row", slot => slot.min_w(24))
          .when(node.type === "column", slot => slot.min_h(24)))
        .border_1().border_color(t.muted).bg(this.overviewGroupHover === id ? t.selected : t.surface)
        .text_color(t.muted).cursor_pointer().tooltip(`Move into ${label}, position ${index + 1}. No new subdivision.`)
        .on_hover((hovered, cx) => { this.overviewGroupHover = hovered ? id : null; cx.notify(); })
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
        .on_mouse_up("left", (_event, cx) => {
          this.overviewGroupDrop(node.id, index, cx); cx.stop_propagation();
        }).child(content);
      const children = [];
      node.children.forEach((child, index) => {
        children.push(dropTarget(`focus-overview-slot-${node.id}-${index}`, index, "+"));
        children.push(renderNode(child, `${path} / ${label}`));
      });
      children.push(dropTarget(`focus-overview-slot-${node.id}-${node.children.length}`, node.children.length, "+"));
      return v_flex().id(`focus-overview-group-${node.id}`).flex_1().min_w(0).p(8).gap(8).rounded(5)
        .border_1().border_color(t.muted).bg(t.popover)
        .child(div().text_size(10).text_color(t.muted).child(`${label} · ${axis} · ${node.children.length} children`))
        .child(dropTarget(`focus-overview-enter-${node.id}`, node.children.length, `Move into ${label} · drop here or choose as destination`))
        .child((node.type === "row" ? h_flex() : v_flex()).flex_1().gap(8).children(children));
    };
    const diagram = renderNode(tree.children[1]);
    const modeLabels = [["swap", "Swap"], ["left", "New split left"], ["right", "New split right"], ["up", "New split above"], ["down", "New split below"], ["merge", "Merge as tabs"]];
    return this.dialog("Overview", "Nested borders show exactly what belongs inside each subdivision. Edits apply immediately; source terminals keep running.")
      .on_key_down((event, cx) => {
        if (event.key === "escape") {
          if (this.overviewArmed || this.overviewDrag) { this.overviewArmed = false; this.overviewDrag = null; cx.notify(); }
          else this.close();
        } else if (event.key === "z" && event.modifiers?.control) this.undoOverview(cx);
        else if (this.overviewSelected && ["left", "right", "up", "down"].includes(event.key)) {
          this.overviewChange(layout => moveCell(layout, this.overviewSelected, event.key), cx);
        } else return;
        cx.stop_propagation();
      })
      .on_mouse_up("left", (_event, cx) => { this.overviewDrag = null; cx.notify(); })
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().child(`${entries.length} / ${MAX_CELLS} tiles · ${this.overviewSelected ? `${names.get(this.overviewSelected)} selected` : "No tile selected"}`))
        .child(this.button("focus-overview-undo", "Undo · Ctrl+Z", (_event, cx) => this.undoOverview(cx), this.overviewUndo.length > 0)))
      .child(div().text_size(11).text_color(t.muted).child(this.overviewSelected ? `Inside: ${ancestors.map(node => groupNames.get(node.id)).join(" / ")}` : "Click a tile to select; click it again to deselect."))
      .child(h_flex().gap(6).items_center()
        .child(this.button("focus-overview-promote", "Move to parent group ↑", (_event, cx) => {
          this.overviewChange(layout => promoteCell(layout, this.overviewSelected), cx);
        }, ancestors.length > 1))
        .child(this.button("focus-overview-earlier", "Earlier in group", (_event, cx) => {
          this.overviewChange(layout => reorderCell(layout, this.overviewSelected, -1), cx);
        }, siblingIndex > 0))
        .child(this.button("focus-overview-later", "Later in group", (_event, cx) => {
          this.overviewChange(layout => reorderCell(layout, this.overviewSelected, 1), cx);
        }, siblingIndex >= 0 && siblingIndex < parent.children.length - 1)))
      .child(h_flex().gap(6).children(modeLabels.map(([mode, label]) => this.button(`focus-overview-mode-${mode}`, label, (_event, cx) => {
        this.overviewMode = mode; this.overviewArmed = false; cx.notify();
      }, true, this.overviewMode === mode))))
      .child(h_flex().gap(6).items_center()
        .child(this.button("focus-overview-destination", this.overviewArmed ? "Cancel destination" : "Choose destination…", (_event, cx) => {
          this.overviewArmed = !this.overviewArmed; cx.notify();
        }, !!this.overviewSelected && entries.length > 1, this.overviewArmed))
        .child(div().text_size(11).text_color(t.muted).child(this.overviewArmed ? "Click a group’s Move into area or + slot to move there; click a tile for the operation above." : "Drag to a group’s Move into area or + slot to reparent; drop on a tile for the operation above.")))
      .child(div().flex_1().min_h(0).overflow_scroll().child(diagram))
      .child(h_flex().items_center().gap(6)
        .child(div().text_size(11).child("Swap selected with neighbor:"))
        .children(["left", "up", "down", "right"].map(direction => this.button(`focus-overview-nudge-${direction}`, direction, (_event, cx) => {
          this.overviewChange(layout => moveCell(layout, this.overviewSelected, direction), cx);
        }, !!this.overviewSelected && entries.length > 1))))
      .child(div().text_size(11).text_color(t.muted).child(this.overviewMode === "merge"
        ? "Merge appends all source tabs to the target, then removes the source tile and collapses its subdivision. Undo restores it."
        : "Group drop areas move into existing groups, regardless of tile operation. + slots set the exact position. New split creates a subdivision; arrows swap neighbors."))
      .child(this.errorLine());
  }
  renderGrid() {
    const t = this.colors();
    const dimension = (label, field) => h_flex().items_center().gap(8)
      .child(div().w(80).text_color(t.muted).child(label))
      .children([1, 2, 3, 4].map(number => this.button(`focus-${field}-${number}`, String(number), (_event, cx) => { this[field] = number; this.error = ""; cx.notify(); }, true, this[field] === number)));
    return this.dialog("Resize the grid", "Assigned terminals stay in reading order. Subdivisions and custom divider sizes are replaced.")
      .child(dimension("Columns", "columns"))
      .child(dimension("Rows", "rows"))
      .child(div().text_size(11).text_color(t.dim).child(`${this.columns * this.rows} cells · grids too small for your assigned terminals are rejected`))
      .child(this.errorLine())
      .child(h_flex().gap(8)
        .child(this.button("focus-grid-cancel", "Cancel", () => this.close()))
        .child(this.button("focus-grid-apply", "Apply grid", (_event, cx) => this.change(tree => reshape(tree, this.columns, this.rows), cx, true), true, true)));
  }
  render() {
    switch (this.options().role) {
      case "toolbar": return this.renderToolbar();
      case "toolbar-panel": return this.renderToolbarPanel();
      case "zoom-footer": return this.renderZoomFooter();
      case "overview-empty": return div().size_full().bg(this.colors().background).child("Empty tab");
      case "cell": return this.renderCell();
      case "empty": return this.renderEmpty();
      case "picker": return this.renderPicker();
      case "actions": return this.renderActions();
      case "layout-overview": return this.renderLayoutOverview();
      case "grid": return this.renderGrid();
      case "cell-menu": return this.renderCellMenu();
      case "rename": return this.renderRename();
      default: return this.renderLaunch();
    }
  }
}
