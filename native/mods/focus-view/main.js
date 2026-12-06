import { View, div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { theme, props, layout, layouts, spaces, panes, terminals, run, shared, setShared, openOverlay, closeOverlay, checking, window as appWindow } from "herdr";
import { MOD, ROOT, MAX_CELLS, normalizeLayout, cells, findCell, selection, splitCell, removeCell, assignCell, reshape, addCell, catalog } from "./model.js";

// Native GPUI only. Cells attach existing terminal sessions; no sessions are spawned,
// moved, killed, or relabelled by this mod.
const FALLBACK = { background: "#15171a", surface: "#1c1f23", foreground: "#e5e7eb", muted: "#a0a5ae", dim: "#858b95", border: "#363b43", accent: "#a7d879", hover: "#ffffff12", popover: "#202328" };
const PAGE_SIZE = 6;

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
    if (this.options().role === "toolbar" && !checking()) {
      cx.timer.every(1000, cx => this.reconcile(cx));
    }
    if (this.options().role === "picker") {
      this.input = InputState.new({ placeholder: "Search every space, tab, terminal, or folder…" });
      this.input.on("change", (_event, cx) => {
        this.filter = this.input.value(); this.at = 0; this.page = 0; this.error = ""; cx.notify();
      });
      this.input.on("submit", (_event, cx) => this.choose(this.entries()[this.at], cx));
      this.input.focus();
    }
  }

  colors() { return { ...FALLBACK, ...theme() }; }
  close() { const id = this.options().overlay; if (id) closeOverlay(id); }
  current() { return normalizeLayout(layout()); }
  reconcile(cx) {
    if (checking() || !appWindow()?.visible) return;
    const original = layout();
    if (original?.id !== ROOT) return;
    try {
      const recovered = normalizeLayout(original);
      if (JSON.stringify(recovered) !== JSON.stringify(original)) run("layout.set", { layout: recovered });
    } catch (error) {
      // Do not guess at repairs for unrelated corruption or overwrite that file.
      const message = String(error?.message ?? error);
      if (this.error !== message) { this.error = message; cx?.notify(); }
    }
  }
  attempt(action, cx) {
    try { action(); this.error = ""; }
    catch (error) { this.error = String(error?.message ?? error); }
    cx?.notify();
  }
  change(transform, cx, close = false) {
    this.attempt(() => {
      const next = transform(this.current());
      if (close) this.close();
      run("layout.set", { layout: next });
    }, cx);
  }
  picker(cell) { openOverlay({ mod: MOD, props: { role: "picker", cell }, width: 760, height: 610 }); }
  button(id, label, action, enabled = true, accent = false) {
    const t = this.colors();
    return div().id(id).px(9).py(5).rounded(5).flex_none().text_size(12)
      .text_color(enabled ? (accent ? t.background : t.foreground) : t.dim)
      .bg(accent && enabled ? t.accent : t.surface)
      .when(enabled, node => node.cursor_pointer().hover(style => style.bg(accent ? t.accent : t.hover))
        .on_mouse_down("left", (_event, cx) => cx.stop_propagation()).on_click(action))
      .child(label);
  }
  errorLine() { return div().text_size(11).text_color("#efb1a6").child(this.error || ""); }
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
  renderLaunch() {
    return this.dialog("Focus View", "One native canvas. Existing terminals from any space or tab.")
      .child(div().text_color(this.colors().muted).child("Split cells, drag native dividers, and use + Add to choose a terminal. Source tabs stay unchanged. Whole-tab and mod-pane embedding are not supported by this API."))
      .child(this.button("focus-enter", "Open Focus View", () => this.enter(), true, true));
  }
  renderToolbar() {
    const t = this.colors();
    let count = 0;
    try { count = cells(this.current()).length; } catch {}
    return v_flex().size_full().min_w(0).bg(t.surface).px(12).justify_center()
      .child(h_flex().items_center().gap(10).min_w(0)
        .child(div().font_semibold().text_size(14).child("Focus View"))
        .child(div().text_size(11).text_color(t.dim).child(`${count} / ${MAX_CELLS} cells`))
        .child(div().flex_1())
        .child(this.button("focus-grid", "Grid", () => openOverlay({ mod: MOD, props: { role: "grid" }, width: 530, height: 370 })))
        .child(this.button("focus-add-cell", "+ Cell", (_event, cx) => this.change(addCell, cx), count < MAX_CELLS))
        .child(this.button("focus-leave", "Leave focus", () => {
          const previous = shared("focus-view.return-layout");
          run("layout.switch", { name: typeof previous === "string" && layouts().includes(previous) && previous !== MOD ? previous : "main" });
        })))
      .when(Boolean(this.error), node => node.child(this.errorLine()));
  }
  renderCell() {
    const t = this.colors(); const p = this.options();
    let cell; let count = 0;
    try { const tree = this.current(); cell = findCell(tree, p.cell); count = cells(tree).length; } catch {}
    const selected = cell ? selection(cell) : p.selection;
    const live = selected && terminals().some(terminal => terminal.address === selected.terminal && terminal.state === "live");
    const sourcePane = selected && panes().find(pane => pane.terminal === selected.terminal);
    const tabId = sourcePane?.tab ?? selected?.tabId;
    const sourceSpace = selected && spaces().find(space => space.tabs.some(tab => tab.id === tabId));
    const sourceTab = sourceSpace?.tabs.find(tab => tab.id === tabId);
    const title = selected ? `${sourceSpace?.name ?? selected.spaceName} / ${sourceTab?.name ?? selected.tabName} · ${selected.terminal}${live ? "" : " · unavailable"}` : "Empty cell";
    return v_flex().size_full().min_w(0).bg(t.surface).px(6).justify_center()
      .child(h_flex().items_center().gap(4).min_w(0)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(selected ? t.foreground : t.dim).child(title))
        .child(this.button("focus-replace", selected ? "Replace" : "+ Add", () => this.picker(p.cell)))
        .child(this.button("focus-split-x", "↔", (_event, cx) => this.change(tree => splitCell(tree, p.cell, "right"), cx), count < MAX_CELLS))
        .child(this.button("focus-split-y", "↕", (_event, cx) => this.change(tree => splitCell(tree, p.cell, "down"), cx), count < MAX_CELLS))
        .child(this.button("focus-cell-menu", "…", () => openOverlay({ mod: MOD, props: { role: "cell-menu", cell: p.cell }, width: 490, height: 330 }))))
      .when(Boolean(this.error), node => node.child(this.errorLine()));
  }
  renderEmpty() {
    const t = this.colors();
    return v_flex().size_full().min_w(0).min_h(0).items_center().justify_center().gap(12).bg(t.background).p(12)
      .child(div().font_semibold().text_size(15).text_color(t.foreground).child("Bring your work here"))
      .child(div().text_size(11).text_color(t.dim).child("Any space. Any tab’s terminal."))
      .child(this.button("focus-add", "+ Add", () => this.picker(this.options().cell), true, true));
  }
  renderCellMenu() {
    const id = this.options().cell;
    const choose = (transform, cx) => this.change(transform, cx, true);
    return this.dialog("Organize this cell", "These actions only change this view. The source terminal keeps running.")
      .child(this.button("focus-menu-x", "Split side by side", (_event, cx) => choose(tree => splitCell(tree, id, "right"), cx)))
      .child(this.button("focus-menu-y", "Split top and bottom", (_event, cx) => choose(tree => splitCell(tree, id, "down"), cx)))
      .child(this.button("focus-clear", "Clear terminal · keep cell", (_event, cx) => choose(tree => assignCell(tree, id, null), cx)))
      .child(this.button("focus-remove", "Remove cell · collapse subdivision", (_event, cx) => choose(tree => removeCell(tree, id), cx)))
      .child(this.errorLine());
  }

  entries() {
    const groups = catalog(spaces(), panes(), terminals(), this.filter);
    return groups.flatMap(group => group.choices.length
      ? group.choices.map(choice => ({ ...group, choice }))
      : [{ ...group, choice: null }]);
  }
  disabledReason(entry) {
    if (!entry?.choice) return "No terminal panes · native mod panes cannot be embedded";
    if (entry.choice.unavailable || !terminals().some(terminal => terminal.address === entry.choice.terminal && terminal.state === "live")) return "Terminal unavailable / machine disconnected";
    let used = [];
    try { used = cells(this.current()).filter(cell => cell.id !== this.options().cell).map(selection).filter(Boolean); } catch { return "Focus View is no longer active"; }
    if (used.some(selected => selected.terminal === entry.choice.terminal)) return "Already in this view";
    return "";
  }
  choose(entry, cx) {
    if (!entry) return;
    const reason = this.disabledReason(entry);
    if (reason) { this.error = reason; cx?.notify(); return; }
    this.change(tree => assignCell(tree, this.options().cell, entry.choice), cx, true);
  }
  move(delta, cx) {
    const entries = this.entries();
    if (!entries.length) return;
    this.at = (this.at + delta + entries.length) % entries.length;
    this.page = Math.floor(this.at / PAGE_SIZE); cx.notify();
  }
  renderPicker() {
    const t = this.colors(); const entries = this.entries();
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
      .child(h_flex().h(36).flex_none().px(10).items_center().bg(t.background).rounded(6).border_1().border_color(t.accent)
        .child(Input.new(this.input).flex_1().h_full().text_size(12).text_color(t.foreground)))
      .child(v_flex().id("focus-results").flex_1().min_h(0).overflow_y_scrollbar().gap(5)
        .when(!shown.length, node => node.child(div().py(25).text_color(t.muted).child("No matching tabs or terminals.")))
        .children(shown.map((entry, index) => {
          const position = this.page * PAGE_SIZE + index;
          const reason = this.disabledReason(entry);
          const on = position === this.at;
          return v_flex().id(`focus-result-${position}`).px(10).py(9).gap(3).rounded(5)
            .bg(on ? t.hover : t.surface).text_color(reason ? t.dim : t.foreground)
            .when(!reason, node => node.cursor_pointer().hover(style => style.bg(t.hover)).on_click((_event, cx) => this.choose(entry, cx)))
            .child(div().text_size(12).font_semibold().child(`${entry.space.name} / ${entry.tab.name}${entry.space.machine ? ` · ${entry.space.machine}` : ""}`))
            .child(div().text_size(11).truncate().text_color(t.muted).child(reason || `${entry.choice.title || entry.choice.terminal} · ${entry.choice.terminal}${entry.choice.cwd ? ` · ${entry.choice.cwd}` : ""}`));
        })))
      .child(this.errorLine())
      .child(h_flex().items_center().gap(8)
        .child(div().flex_1().text_size(10).text_color(t.dim).child(`${entries.length} results · ${this.page + 1}/${pages} · ↑ ↓ Enter to choose`))
        .child(this.button("focus-page-prev", "Previous", (_event, cx) => { this.page--; this.at = this.page * PAGE_SIZE; cx.notify(); }, this.page > 0))
        .child(this.button("focus-page-next", "Next", (_event, cx) => { this.page++; this.at = this.page * PAGE_SIZE; cx.notify(); }, this.page < pages - 1)));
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
      case "cell": return this.renderCell();
      case "empty": return this.renderEmpty();
      case "picker": return this.renderPicker();
      case "grid": return this.renderGrid();
      case "cell-menu": return this.renderCellMenu();
      default: return this.renderLaunch();
    }
  }
}
