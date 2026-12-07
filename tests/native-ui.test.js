// Interaction harness for the native view. The actual GPUI element contract is
// checked separately by check-native.py; these stubs only dispatch its callbacks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as model from '../native/mods/focus-view/model.js';
import { createHash } from 'node:crypto';
import { foldLabelSvg } from '../native/mods/focus-view/fold-label.js';

function element() {
  const node = { children: [], events: {}, styles: {}, id: null };
  let proxy;
  proxy = new Proxy(node, { get(target, key) {
    if (key in target && key !== 'children' && key !== 'id') return target[key];
    if (key === 'child') return child => { if (child) target.children.push(child); return proxy; };
    if (key === 'children') return children => { target.children.push(...children.filter(Boolean)); return proxy; };
    if (key === 'id') return value => { target.id = value; return proxy; };
    if (key === 'when') return (condition, callback) => condition ? callback(proxy) : proxy;
    if (key.startsWith('on_')) return (...args) => { target.events[key] = args.at(-1); return proxy; };
    if (key === '_node') return target;
    if (['w', 'ml', 'flex_none', 'flex_1', 'justify_center', 'justify_end', 'absolute', 'right'].includes(key) || key === 'bg' || key === 'text_color' || key === 'font_family' || key === 'font_weight' || key === 'opacity' || key === 'text_size' || key === 'spin' || key === 'tooltip') return value => { target.styles[key] = value; return proxy; };
    return () => proxy;
  }});
  return proxy;
}
function byId(tree, id) {
  if (!tree || typeof tree === 'string') return null;
  if (tree._node?.id === id) return tree;
  for (const child of tree._node?.children || []) { const match = byId(child, id); if (match) return match; }
  return null;
}
test('focusing folded cells preserves folding and sizing without rewriting the layout', () => {
  for (const selected of [select(1), null]) {
    const tree = model.createLayout(2, 1, [selected]);
    const id = model.cells(tree)[0].id;
    const folded = model.toggleFoldCell(tree, id);
    const h = harness('cell', folded);
    h.view.focusCell(id);
    assert.deepEqual(h.state.tree, folded);
    assert.equal(model.isFolded(model.findCell(h.state.tree, id)), true);
    assert.equal(h.state.shared.get('focus-view.active-cell'), id);
    assert.equal(h.state.calls.some(call => call.command === 'layout.set'), false);
    if (selected) assert.ok(h.state.calls.some(call => call.command === 'pane.focus' && call.args.terminal === 't1'));
    else assert.equal(h.state.shared.get('focus-view.empty-focus').cell, id);
  }
});

test('folded vertical labels write a rotated outline asset and render it when ready', async () => {
  const tree = model.createLayout(2, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  const h = harness('cell', model.toggleFoldCell(tree, id));
  h.view.renderCell();
  h.state.deferred.splice(0).forEach(callback => callback());
  for (const task of h.state.tasks.splice(0)) await task();
  assert.equal(h.state.labelWrites.length, 1);
  assert.match(h.state.labelWrites[0].source, /rotate\(90\)/);
  assert.match(h.state.labelWrites[0].source, /<path /);
  const name = byId(h.view.renderCell(), 'focus-cell-folded-name');
  assert.ok(name._node.children[0]._node.asset.endsWith('.svg'));
  h.view.renderCell();
  assert.equal(h.state.deferred.length, 0, 'unchanged names do not rewrite assets');
});

test('toolbar upgrades already-folded layouts to full-height narrow strips', () => {
  const tree = model.createLayout(2, 1);
  const id = model.cells(tree)[0].id;
  const legacy = model.toggleFoldCell(tree, id);
  const cell = model.findCell(legacy, id);
  cell.size = { px: 140 }; cell.min = 140; cell.max = 140;
  cell.children[1].size = { px: 22 };
  delete cell.children[1].content.props.folded.axis;
  const h = harness('toolbar', legacy);
  h.view.syncFocusBorder();
  const updated = model.findCell(h.state.tree, id);
  assert.equal(updated.size.px, 26);
  assert.equal(updated.children[1].size, undefined);
  assert.equal(model.isFolded(updated), true);
});

test('folded column cells keep a horizontal name in their thin horizontal strip', () => {
  let tree = model.createLayout(1, 1);
  const id = model.cells(tree)[0].id;
  tree = model.renameCell(model.splitCell(tree, id, 'down'), id, 'Build');
  const h = harness('cell', model.toggleFoldCell(tree, id));
  assert.deepEqual(byId(h.view.renderCell(), 'focus-cell-folded-name')._node.children, ['Build']);
});

test('folded cells show their name and expand without losing their terminal', () => {
  let tree = model.createLayout(2, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.renameCell(tree, id, 'Build');
  const h = harness('cell', tree);
  h.view.headerHovered = true;
  byId(h.view.renderCell(), 'focus-fold')._node.events.on_click({}, h.cx);
  assert.equal(model.findCell(h.state.tree, id).children[0].hidden, true);
  const bar = h.view.renderCell();
  const label = h.view.loadFoldLabel('Build');
  assert.match(label.source, /rotate\(90\)/);
  label.ready = true;
  const rendered = byId(h.view.renderCell(), 'focus-cell-folded-name');
  assert.equal(rendered._node.children[0]._node.asset, label.path);
  assert.equal(rendered._node.children[0]._node.styles.w, 18);
  assert.equal(byId(bar, 'focus-cell-controls'), null);
  bar._node.events.on_click({}, h.cx);
  assert.deepEqual(h.state.tree, tree);
});

const select = n => ({ terminal: `t${n}`, tabId: `tab${n}`, tabName: `Tab ${n}`, spaceName: 'Project', machine: null });
function harness(role, tree = model.createLayout(), overrides = {}) {
  const state = {
    tree, calls: [], overlays: [], closed: [], timers: [], deferred: [], tasks: [], commandWaiters: [], visible: true, isChecking: false, shared: new Map([['layout', 'focus-view']]),
    props: { role, cell: model.cells(tree)[0].id, overlay: 'dialog' },
    spaces: [{ id: 's1', name: 'Project', machine: null, tabs: [{ id: 'tab1', name: 'Tab 1' }, { id: 'tab2', name: 'Tab 2' }] }],
    panes: [{ tab: 'tab1', terminal: 't1', title: 'Agent one' }, { tab: 'tab2', terminal: 't2', title: 'Agent two' }],
    terminals: [{ address: 't1', state: 'live' }, { address: 't2', state: 'live' }],
  };
  Object.assign(state, overrides);
  // Separate mod instances share the host layout, shared store, and keyboard.
  const runtime = overrides.runtime;
  if (runtime) {
    state.shared = runtime.shared;
    for (const key of ['tree', 'visible', 'focused']) Object.defineProperty(state, key, {
      get: () => runtime[key], set: value => { runtime[key] = value; },
    });
  }
  const input = { handlers: {}, text: '', on(name, callback) { this.handlers[name] = callback; }, value() { return this.text; }, focus() { state.inputFocused = true; if (runtime) runtime.keyboard = `${state.props.overlay}:input`; }, blur() { state.inputBlurred = true; } };
  const imports = {
    createHash, foldLabelSvg, appHome: () => '/fixture',
    mkdir: async () => {}, writeFile: async (path, source) => { (state.labelWrites ??= []).push({ path, source }); },
    View: class {}, div: element, svg: path => { const el = element(); el._node.asset = path; return el; }, h_flex: element, v_flex: element,
    Input: { new: element }, InputState: { new: options => { input.text = options?.value ?? ''; return input; } },
    nextCommand: () => new Promise(resolve => state.commandWaiters.push(resolve)),
    theme: () => state.theme ?? {}, settings: () => state.settings ?? {}, props: () => state.props, layout: () => state.tree,
    terminalRows: (terminal, from, count) => {
      state.previewReads ??= [];
      state.previewReads.push({ terminal, from, count });
      const rows = state.output?.[terminal];
      return rows ? { total: rows.length, rows: rows.slice(from, from + count).map(text => ({ cells: [...text].map(text => ({ text })), wrapped: false })) } : null;
    },
    checking: () => state.isChecking, focused: () => state.focused ?? null, appWindow: () => ({ visible: state.visible }),
    layouts: () => ['main', 'terminals', 'focus-view'], spaces: () => state.spaces, panes: () => state.panes, terminals: () => state.terminals, agents: () => state.agents ?? [],
    run: (command, args) => { state.calls.push({ command, args }); if (command === 'layout.set') { if (state.layoutSetError) throw new Error(state.layoutSetError); if (state.queueLayoutSets) state.pendingLayout = args.layout; else state.tree = args.layout; } if (command === 'pane.focus') { state.handleFocused = false; if (runtime) runtime.keyboard = args.terminal; } },
    shared: key => state.shared.get(key), setShared: (key, value) => state.shared.set(key, value),
    openOverlay: spec => { state.overlays.push(spec); return `overlay-${state.overlays.length}`; }, closeOverlay: id => state.closed.push(id), ...model,
  };
  const source = readFileSync(new URL('../native/mods/focus-view/main.js', import.meta.url), 'utf8')
    .split('\n').filter(line => !line.startsWith('import ')).join('\n').replace('export default class FocusView', 'return class FocusView');
  const FocusView = new Function(...Object.keys(imports), source)(...Object.values(imports));
  const view = new FocusView();
  const cx = { spawn: callback => state.tasks.push(callback), focus_handle: () => ({ focus() { state.handleFocused = true; if (runtime) runtime.keyboard = `${state.props.overlay}:handle`; }, is_focused() { return Boolean(state.handleFocused); } }), notify() {}, stop_propagation() {}, timer: { after: (ms, callback) => { (state.delays ??= []).push(ms); state.deferred.push(() => callback(cx)); }, every: (_ms, callback) => state.timers.push(callback) } };
  view.init(state.props, cx);
  const click = id => {
    const node = byId(state.props.role === 'toolbar' ? view.renderToolbarPanel() : view.render(), id);
    assert.ok(node, `Expected native control ${id}`);
    assert.equal(typeof node.events.on_click, 'function', `Expected enabled control ${id}`);
    node.events.on_click({}, cx);
  };
  return { state, view, cx, input, click };
}

function textContent(tree) {
  if (typeof tree === 'string') return tree;
  return (tree?._node?.children ?? []).map(textContent).join('\n');
}
function overviewMouse(h, cell, event) {
  const tile = byId(h.view.render(), `focus-overview-tile-${cell}`);
  assert.ok(tile, `Expected overview tile ${cell}`);
  tile.events[event]({}, h.cx);
}

function overviewGroupMouse(h, id, event = 'on_mouse_up') {
  const target = byId(h.view.render(), id);
  assert.ok(target, `Expected group destination ${id}`);
  assert.equal(typeof target.events[event], 'function');
  target.events[event]({}, h.cx);
}

function overviewNestedGroups() {
  let tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [tile1, tile2] = model.cells(tree).map(cell => cell.id);
  tree = model.splitCell(tree, tile2, 'down');
  const tile3 = model.cells(tree)[2].id;
  tree = model.assignCell(tree, tile3, select(3));
  tree = model.addTab(tree, tile2, select(4));
  tree = model.addTab(tree, tile3, null);
  const a = tree.children[1].children[0].id;
  const b = tree.children[1].children[0].children[1].id;
  return { tree, tile1, tile2, tile3, a, b };
}

function overviewNode(tree, id) {
  if (tree.id === id) return tree;
  return tree.children?.map(child => overviewNode(child, id)).find(Boolean);
}

function assertOverviewTilesPreserved(before, after) {
  assert.equal(model.cells(after).length, model.cells(before).length);
  for (const cell of model.cells(before)) {
    assert.deepEqual(model.panelTabs(model.findCell(after, cell.id)), model.panelTabs(cell), `Tabs preserved for ${cell.id}`);
  }
  model.assertFocus(after);
}

test('Overview opens a separate 1100x760 window from the root click or O shortcut', () => {
  for (const method of ['click', 'key']) {
    const tree = model.createLayout(2, 1, [select(1), select(2)]);
    const h = harness('actions', tree);
    if (method === 'click') h.click('focus-action-1');
    else h.view.renderActions().events.on_key_down({ key: 'o' }, h.cx);
    assert.deepEqual(h.state.overlays, [{ mod: model.MOD, kind: 'window',
      props: { role: 'layout-overview', cell: model.cells(tree)[0].id }, width: 1100, height: 760 }]);
    assert.deepEqual(h.state.closed, ['dialog']);
    assert.deepEqual(h.state.calls, []);
    assert.deepEqual(h.state.tree, tree);
  }
});

test('layout Overview renders nested groups and named, folded, active and empty tabs', () => {
  let tree = model.createLayout(2, 1, [select(1), select(2)]);
  const first = model.cells(tree)[0].id;
  tree = model.splitCell(tree, first, 'down');
  tree = model.renameCell(tree, first, 'Build');
  tree = model.addTab(tree, first, select(3));
  tree = model.toggleFoldCell(tree, first);
  const h = harness('layout-overview', tree);
  const rendered = h.view.render();
  const board = tree.children[1];
  assert.ok(byId(rendered, `focus-overview-group-${board.id}`));
  const checkGroups = node => {
    if (model.findCell(tree, node.id)) return;
    const group = byId(rendered, `focus-overview-group-${node.id}`);
    assert.ok(group, `Expected subdivision ${node.id}`);
    assert.match(textContent(group), new RegExp(`${node.type === 'row' ? 'side by side →' : 'stacked ↓'} · ${node.children.length} children`));
    for (const child of node.children) {
      assert.ok(byId(group, `focus-overview-${model.findCell(tree, child.id) ? 'tile' : 'group'}-${child.id}`));
      checkGroups(child);
    }
  };
  checkGroups(board);
  assert.match(textContent(rendered), /Group 1/);
  assert.match(textContent(rendered), /Empty tab/);
  const tile = byId(rendered, `focus-overview-tile-${first}`);
  assert.match(textContent(tile), /Tile 1 · Selected · Folded/);
  assert.match(textContent(tile), /Build/);
  assert.match(textContent(tile), /○ Project \/ Tab 1 · t1/);
  assert.match(textContent(tile), /● Project \/ Tab 3 · t3/);
  assert.match(tile.styles.tooltip, /Board.*Tile 1/);
  assert.equal(h.state.tree, tree, 'rendering does not rewrite the saved board');
});

test('Overview clicking the selected tile deselects it persistently and another click only selects', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [first, second] = model.cells(tree).map(cell => cell.id);
  const h = harness('layout-overview', tree);
  const clickTile = id => {
    overviewMouse(h, id, 'on_mouse_down');
    overviewMouse(h, id, 'on_mouse_up');
  };
  clickTile(first);
  assert.equal(h.view.overviewSelected, null);
  assert.match(textContent(h.view.render()), /No tile selected/);
  assert.equal(h.view.overviewSelected, null, 'render must not reselect the first tile');
  for (const id of ['focus-overview-destination', 'focus-overview-promote', 'focus-overview-earlier', 'focus-overview-later', 'focus-overview-nudge-right']) {
    assert.equal(byId(h.view.render(), id).events.on_click, undefined, `${id} must be disabled`);
  }
  h.view.render().events.on_key_down({ key: 'right' }, h.cx);
  clickTile(second);
  assert.equal(h.view.overviewSelected, second);
  clickTile(first);
  assert.equal(h.view.overviewSelected, first);
  assert.deepEqual(h.state.tree, tree);
  assert.equal(h.view.overviewUndo.length, 0);
  assert.equal(h.state.calls.length, 0);
});

test('Overview deselecting cancels destination mode so the next click does not swap', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [first, second] = model.cells(tree).map(cell => cell.id);
  const h = harness('layout-overview', tree);
  h.click('focus-overview-destination');
  overviewMouse(h, first, 'on_mouse_down');
  overviewMouse(h, first, 'on_mouse_up');
  assert.equal(h.view.overviewSelected, null);
  assert.equal(h.view.overviewArmed, false);
  assert.equal(h.view.overviewDrag, null);
  overviewMouse(h, second, 'on_mouse_down');
  overviewMouse(h, second, 'on_mouse_up');
  assert.equal(h.view.overviewSelected, second);
  assert.deepEqual(h.state.tree, tree);
  assert.equal(h.view.overviewUndo.length, 0);
});

test('Overview can drag an unselected tile without relying on selection mode', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [first, second] = model.cells(tree).map(cell => cell.id);
  const h = harness('layout-overview', tree);
  overviewMouse(h, first, 'on_mouse_down');
  overviewMouse(h, first, 'on_mouse_up');
  assert.equal(h.view.overviewSelected, null);
  overviewMouse(h, second, 'on_mouse_down');
  overviewMouse(h, first, 'on_mouse_up');
  assert.deepEqual(h.state.tree, model.swapCells(tree, second, first));
  assert.equal(h.view.overviewSelected, second);
});

test('Overview mouse down on a source and mouse up on a target swaps whole tiles', () => {
  let tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [source, target] = model.cells(tree).map(cell => cell.id);
  tree = model.addTab(tree, source, select(3));
  const h = harness('layout-overview', tree);
  overviewMouse(h, source, 'on_mouse_down');
  assert.equal(h.view.overviewDrag, source);
  assert.equal(h.state.tree, tree);
  overviewMouse(h, target, 'on_mouse_up');
  assert.deepEqual(h.state.tree, model.swapCells(tree, source, target));
  assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, source)), [select(1), select(3)]);
  assert.equal(h.view.overviewDrag, null);
  assert.equal(h.view.overviewSelected, source);
  assert.equal(h.view.overviewUndo.length, 1);
  h.click('focus-overview-undo');
  assert.deepEqual(h.state.tree, tree);
  assert.equal(h.view.overviewUndo.length, 0);
});

test('Overview mouse insertion relocates tiles beside targets in all four directions', () => {
  for (const direction of ['left', 'right', 'up', 'down']) {
    const tree = model.createLayout(2, 1, [select(1), select(2)]);
    const [source, target] = model.cells(tree).map(cell => cell.id);
    const h = harness('layout-overview', tree);
    h.click(`focus-overview-mode-${direction}`);
    overviewMouse(h, source, 'on_mouse_down');
    overviewMouse(h, target, 'on_mouse_up');
    assert.equal(h.view.error, '');
    const findParent = node => node.children?.some(child => child.id === target) ? node
      : node.children?.map(findParent).find(Boolean);
    const group = findParent(h.state.tree.children[1]);
    assert.equal(group.type, ['left', 'right'].includes(direction) ? 'row' : 'column');
    assert.deepEqual(group.children.map(cell => cell.id), ['left', 'up'].includes(direction) ? [source, target] : [target, source]);
    assert.equal(model.cells(h.state.tree).length, 2);
    assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, source)), [select(1)]);
    h.click('focus-overview-undo');
    assert.deepEqual(h.state.tree, tree);
  }
});

test('Overview click destination merge preserves every tab and removes only the source tile', () => {
  let tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [source, target] = model.cells(tree).map(cell => cell.id);
  tree = model.addTab(tree, source, select(3));
  tree = model.addTab(tree, target, null);
  const h = harness('layout-overview', tree);
  h.click('focus-overview-mode-merge');
  h.click('focus-overview-destination');
  overviewMouse(h, target, 'on_mouse_down');
  assert.equal(h.view.overviewSelected, source, 'arming preserves the source during a target click');
  overviewMouse(h, target, 'on_mouse_up');
  assert.equal(model.findCell(h.state.tree, source), undefined);
  assert.equal(model.cells(h.state.tree).length, 1);
  assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, target)), [select(2), null, select(1), select(3)]);
  assert.equal(h.view.overviewSelected, target);
  assert.equal(h.state.shared.get('focus-view.active-cell'), target);
  assert.equal(h.view.overviewArmed, false);
  h.click('focus-overview-undo');
  assert.deepEqual(h.state.tree, tree);
  assert.equal(h.view.overviewSelected, source);
});

test('Overview group headers move a nested tile into its existing parent in every tile mode', () => {
  for (const mode of ['swap', 'left', 'right', 'up', 'down', 'merge']) {
    for (const method of ['drag', 'destination']) {
      const { tree, tile1, tile2, tile3, a } = overviewNestedGroups();
      const h = harness('layout-overview', tree);
      h.click(`focus-overview-mode-${mode}`);
      overviewMouse(h, tile2, 'on_mouse_down');
      if (method === 'destination') {
        overviewMouse(h, tile2, 'on_mouse_up');
        h.click('focus-overview-destination');
        overviewGroupMouse(h, `focus-overview-enter-${a}`, 'on_mouse_down');
        assert.equal(h.view.overviewSelected, tile2, 'group click preserves the armed source');
      }
      overviewGroupMouse(h, `focus-overview-enter-${a}`);
      assert.equal(h.view.error, '');
      assert.deepEqual(overviewNode(h.state.tree, a).children.map(child => child.id), [tile1, tile3, tile2]);
      assertOverviewTilesPreserved(tree, h.state.tree);
      assert.equal(h.view.overviewSelected, tile2);
      assert.equal(h.state.shared.get('focus-view.active-cell'), tile2);
      assert.equal(h.view.overviewDrag, null);
      assert.equal(h.view.overviewArmed, false);
      assert.equal(h.view.overviewUndo.length, 1);
      h.click('focus-overview-undo');
      assert.deepEqual(h.state.tree, tree);
    }
  }
});

test('Overview slots insert at original group child boundaries for drag and chosen destinations', () => {
  for (const index of [0, 1, 2]) {
    for (const method of ['drag', 'destination']) {
      const { tree, tile1, tile2, tile3, a } = overviewNestedGroups();
      const h = harness('layout-overview', tree);
      h.click('focus-overview-mode-merge');
      overviewMouse(h, tile2, 'on_mouse_down');
      if (method === 'destination') {
        overviewMouse(h, tile2, 'on_mouse_up');
        h.click('focus-overview-destination');
        overviewGroupMouse(h, `focus-overview-slot-${a}-${index}`, 'on_mouse_down');
      }
      overviewGroupMouse(h, `focus-overview-slot-${a}-${index}`);
      const expected = index === 0 ? [tile2, tile1, tile3] : index === 1 ? [tile1, tile2, tile3] : [tile1, tile3, tile2];
      assert.deepEqual(overviewNode(h.state.tree, a).children.map(child => child.id), expected);
      assertOverviewTilesPreserved(tree, h.state.tree);
      h.click('focus-overview-undo');
      assert.deepEqual(h.state.tree, tree);
    }
  }
});

test('Overview moves into an unrelated existing group without creating a split wrapper', () => {
  let { tree, tile1, tile2, tile3, a, b } = overviewNestedGroups();
  tree = model.splitCell(tree, tile1, 'down');
  const group = overviewNode(tree, a).children[0];
  const originalChildren = group.children.map(child => child.id);
  const h = harness('layout-overview', tree);
  h.click('focus-overview-mode-left');
  overviewMouse(h, tile2, 'on_mouse_down');
  overviewGroupMouse(h, `focus-overview-enter-${group.id}`);
  assert.deepEqual(overviewNode(h.state.tree, a).children.map(child => child.id), [group.id, tile3]);
  assert.deepEqual(overviewNode(h.state.tree, group.id).children.map(child => child.id), [...originalChildren, tile2]);
  assert.equal(overviewNode(h.state.tree, b), undefined, 'only the old singleton group collapses');
  assertOverviewTilesPreserved(tree, h.state.tree);
  h.click('focus-overview-undo');
  assert.deepEqual(h.state.tree, tree);
});

test('Overview promotion updates the Inside breadcrumb and undo restores nesting', () => {
  const { tree, tile1, tile2, tile3, a } = overviewNestedGroups();
  const h = harness('layout-overview', tree);
  overviewMouse(h, tile2, 'on_mouse_down');
  overviewMouse(h, tile2, 'on_mouse_up');
  assert.match(textContent(h.view.render()), /Inside: Board \/ Group 1 \/ Group 2/);
  h.click('focus-overview-promote');
  assert.deepEqual(overviewNode(h.state.tree, a).children.map(child => child.id), [tile1, tile3, tile2]);
  assert.match(textContent(h.view.render()), /Inside: Board \/ Group 1\n/);
  assertOverviewTilesPreserved(tree, h.state.tree);
  h.click('focus-overview-undo');
  assert.deepEqual(h.state.tree, tree);
  assert.match(textContent(h.view.render()), /Inside: Board \/ Group 1 \/ Group 2/);
  const root = harness('layout-overview', model.createLayout(1, 1));
  root.click('focus-overview-promote');
  assert.match(textContent(root.view.render()), /Inside: Board\n/);
  assert.equal(byId(root.view.render(), 'focus-overview-promote').events.on_click, undefined);
});

test('Overview earlier and later reorder only immediate siblings and disable boundary controls', () => {
  const { tree, tile1, tile2, tile3, a, b } = overviewNestedGroups();
  for (const [selected, direction, disabled, expected] of [
    [tile2, 'later', 'earlier', [tile3, tile2]],
    [tile3, 'earlier', 'later', [tile3, tile2]],
  ]) {
    const h = harness('layout-overview', tree);
    overviewMouse(h, selected, 'on_mouse_down');
    overviewMouse(h, selected, 'on_mouse_up');
    assert.equal(byId(h.view.render(), `focus-overview-${disabled}`).events.on_click, undefined);
    h.click(`focus-overview-${direction}`);
    assert.deepEqual(overviewNode(h.state.tree, b).children.map(child => child.id), expected);
    assert.deepEqual(overviewNode(h.state.tree, a).children.map(child => child.id), [tile1, b]);
    assert.equal(byId(h.view.render(), `focus-overview-${direction}`).events.on_click, undefined);
    assertOverviewTilesPreserved(tree, h.state.tree);
    h.click('focus-overview-undo');
    assert.deepEqual(h.state.tree, tree);
    assert.equal(h.view.overviewSelected, selected);
  }
});

test('Overview group clicks without a dragged or armed source do not edit the layout', () => {
  const { tree, a, b } = overviewNestedGroups();
  const h = harness('layout-overview', tree);
  for (const group of [tree.children[1].id, a, b]) {
    const node = overviewNode(tree, group);
    for (const id of [`focus-overview-enter-${group}`, ...node.children.map((_, index) => `focus-overview-slot-${group}-${index}`), `focus-overview-slot-${group}-${node.children.length}`]) {
      overviewGroupMouse(h, id, 'on_mouse_down');
      overviewGroupMouse(h, id);
    }
  }
  assert.deepEqual(h.state.tree, tree);
  assert.deepEqual(h.state.calls, []);
  assert.equal(h.view.overviewUndo.length, 0);
});

test('Overview group movement, promotion and sibling ordering record queued results for safe undo', () => {
  for (const operation of ['group', 'slot', 'promote', 'later']) {
    const { tree, tile2, a } = overviewNestedGroups();
    const h = harness('layout-overview', tree, { queueLayoutSets: true });
    overviewMouse(h, tile2, 'on_mouse_down');
    if (operation === 'group' || operation === 'slot') {
      overviewGroupMouse(h, operation === 'group' ? `focus-overview-enter-${a}` : `focus-overview-slot-${a}-0`);
    } else {
      overviewMouse(h, tile2, 'on_mouse_up');
      h.click(`focus-overview-${operation}`);
    }
    assert.deepEqual(h.state.tree, tree, 'host snapshot remains old while queued');
    assert.notDeepEqual(h.state.pendingLayout, tree);
    assertOverviewTilesPreserved(tree, h.state.pendingLayout);
    assert.equal(h.view.overviewUndo.length, 1);
    assert.equal(h.view.overviewUndo[0].after, JSON.stringify(h.state.pendingLayout));
    h.state.tree = h.state.pendingLayout;
    h.click('focus-overview-undo');
    assert.equal(h.view.error, '');
    assert.deepEqual(h.state.pendingLayout, tree);
    assert.equal(h.view.overviewUndo.length, 0);
  }
});

test('Overview directional controls and arrow keys move tiles and Ctrl+Z restores them', () => {
  for (const direction of ['left', 'up', 'down', 'right']) {
    for (const method of ['click', 'key']) {
      const tree = model.createLayout(3, 3, [select(1), select(2)]);
      const selected = model.cells(tree)[4].id;
      const h = harness('layout-overview', tree);
      overviewMouse(h, selected, 'on_mouse_down');
      overviewMouse(h, selected, 'on_mouse_up');
      if (method === 'click') h.click(`focus-overview-nudge-${direction}`);
      else h.view.render().events.on_key_down({ key: direction }, h.cx);
      assert.deepEqual(h.state.tree, model.moveCell(tree, selected, direction));
      assert.notDeepEqual(h.state.tree, tree);
      assert.equal(h.view.overviewSelected, selected);
      h.view.render().events.on_key_down({ key: 'z', modifiers: { control: true } }, h.cx);
      assert.deepEqual(h.state.tree, tree);
      assert.equal(h.view.overviewUndo.length, 0);
    }
  }
});

test('Overview failed edits and failed or stale undo never discard layout data or history', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [source, target] = model.cells(tree).map(cell => cell.id);
  const h = harness('layout-overview', tree);
  h.state.layoutSetError = 'Host rejected layout';
  overviewMouse(h, source, 'on_mouse_down');
  overviewMouse(h, target, 'on_mouse_up');
  assert.match(h.view.error, /Host rejected layout/);
  assert.deepEqual(h.state.tree, tree);
  assert.equal(h.view.overviewUndo.length, 0);
  h.state.layoutSetError = null;
  overviewMouse(h, source, 'on_mouse_down');
  overviewMouse(h, target, 'on_mouse_up');
  const swapped = h.state.tree;
  assert.equal(h.view.overviewUndo.length, 1);
  h.state.layoutSetError = 'Host rejected undo';
  h.click('focus-overview-undo');
  assert.match(h.view.error, /Host rejected undo/);
  assert.deepEqual(h.state.tree, swapped);
  assert.equal(h.view.overviewUndo.length, 1);
  h.state.layoutSetError = null;
  h.state.tree = model.addTab(swapped, target, select(3));
  const external = h.state.tree;
  const writes = h.state.calls.length;
  h.click('focus-overview-undo');
  assert.match(h.view.error, /changed outside Overview/);
  assert.deepEqual(h.state.tree, external);
  assert.equal(h.state.calls.length, writes, 'stale undo must not write a layout');
  assert.equal(h.view.overviewUndo.length, 1);
  assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, target)), [select(2), select(3)]);
});

test('Overview undo records intended results while the host layout command is still queued', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [source, target] = model.cells(tree).map(cell => cell.id);
  const h = harness('layout-overview', tree, { queueLayoutSets: true });
  overviewMouse(h, source, 'on_mouse_down');
  overviewMouse(h, target, 'on_mouse_up');
  assert.deepEqual(h.state.tree, tree, 'host snapshot remains old until command runs');
  assert.equal(h.view.overviewUndo[0].after, JSON.stringify(h.state.pendingLayout));
  h.state.tree = h.state.pendingLayout;
  h.click('focus-overview-undo');
  assert.equal(h.view.error, '');
  assert.deepEqual(h.state.pendingLayout, tree);
  assert.equal(h.view.overviewUndo.length, 0);
  h.state.tree = h.state.pendingLayout;
  h.click('focus-overview-nudge-left');
  assert.equal(h.view.overviewUndo.length, 0, 'boundary no-ops do not create history');
});

test('Overview destination cancel, Escape and background release leave the board unchanged', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const source = model.cells(tree)[0].id;
  const h = harness('layout-overview', tree);
  const key = () => h.view.render().events.on_key_down({ key: 'escape' }, h.cx);
  h.click('focus-overview-destination');
  assert.equal(h.view.overviewArmed, true);
  h.click('focus-overview-destination');
  assert.equal(h.view.overviewArmed, false);
  h.click('focus-overview-destination');
  key();
  assert.equal(h.view.overviewArmed, false);
  assert.deepEqual(h.state.closed, []);
  overviewMouse(h, source, 'on_mouse_down');
  key();
  assert.equal(h.view.overviewDrag, null);
  assert.deepEqual(h.state.closed, []);
  overviewMouse(h, source, 'on_mouse_down');
  h.view.render().events.on_mouse_up({}, h.cx);
  assert.equal(h.view.overviewDrag, null);
  assert.deepEqual(h.state.tree, tree);
  assert.equal(h.view.overviewUndo.length, 0);
  assert.deepEqual(h.state.calls, []);
  key();
  assert.deepEqual(h.state.closed, ['dialog']);
  const close = harness('layout-overview', tree);
  close.click('focus-close');
  assert.deepEqual(close.state.closed, ['dialog']);
  assert.deepEqual(close.state.tree, tree);
});

test('tab Move picks another cell, cancels safely, and appends the active tab', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const [source, destination] = model.cells(tree).map(cell => cell.id);
  const h = harness('actions', tree);
  h.view.setActionMenu('tabs', h.cx);
  h.view.chooseAction('Move', h.cx);
  assert.equal(h.view.moveTabSource, source);
  assert.equal(h.view.movingCell, null);
  assert.equal(byId(h.view.render(), `focus-move-tab-${source}`), null);
  h.click('focus-move-tab-cancel');
  assert.equal(h.view.actionMenu, 'tabs');
  assert.equal(h.state.tree, tree);
  h.view.chooseAction('Move', h.cx);
  h.click(`focus-move-tab-${destination}`);
  assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, source)), [null]);
  assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, destination)), [select(2), select(1)]);
  assert.equal(h.state.shared.get('focus-view.active-cell'), destination);
  assert.equal(h.view.movedCell, destination);
  const single = harness('actions', model.createLayout(1, 1));
  single.view.setActionMenu('tabs', single.cx);
  assert.equal(single.view.actionEnabled('Move'), false);
});

test('split controls use local Lucide icons with directional labels and actions', () => {
  const h = harness('cell', model.createLayout(1, 1), { theme: { foreground: '#ffffff' } });
  h.view.headerHovered = true;
  for (const [id, icon, label] of [
    ['focus-split-left', 'columns-2-plus-left', 'Split left'],
    ['focus-split-x', 'columns-2-plus-right', 'Split right'],
    ['focus-split-up', 'rows-2-plus-top', 'Split up'],
    ['focus-split-y', 'rows-2-plus-bottom', 'Split down'],
  ]) {
    const button = byId(h.view.renderCell(), id);
    assert.equal(button._node.children[0]._node.asset, `mods/focus-view/icons/${icon}.svg`);
    assert.equal(button.styles.tooltip, label);
    assert.equal(button._node.children[0].styles.text_color, '#ffffff');
    button.events.on_hover(true, h.cx);
    assert.equal(byId(h.view.renderCell(), id)._node.children[0].styles.text_color, model.ACTIVE_BORDER.color);
    button.events.on_hover(false, h.cx);
    assert.equal(byId(h.view.renderCell(), id)._node.children[0].styles.text_color, '#ffffff');
    h.click(id);
  }
  assert.equal(model.cells(h.state.tree).length, 5);
});

test('panel menu offers all four split directions', () => {
  for (const id of ['left', 'x', 'up', 'y']) {
    const h = harness('cell-menu', model.createLayout(1, 1));
    h.click(`focus-menu-${id}`);
    assert.equal(model.cells(h.state.tree).length, 2);
  }
});

test('panel footer uses native animated status and updates with the active terminal', () => {
  const tree = model.createLayout(1, 1, [select(1)]);
  const h = harness('cell', tree, { agents: [{ address: 't1', status: 'working' }] });
  let footer = h.view.renderCell();
  const spinner = byId(footer, 'focus-status-spinner');
  assert.equal(spinner._node.asset, 'mods/workspace-chrome/spinner.svg');
  assert.equal(spinner.styles.spin, 900);
  assert.equal(byId(footer, 'focus-panel-status').styles.tooltip, 'Working');
  for (const [status, label] of [['blocked', 'Needs you'], ['done', 'Done']]) {
    h.state.agents[0].status = status;
    footer = h.view.renderCell();
    assert.equal(byId(footer, 'focus-panel-status').styles.tooltip, label);
    assert.equal(byId(footer, 'focus-status-spinner'), null);
  }
  h.state.agents[0].status = 'idle';
  assert.equal(byId(h.view.renderCell(), 'focus-panel-status'), null, 'idle tabs have no activity indicator');
  h.state.agents[0].status = 'working';
  h.state.tree = model.addTab(h.state.tree, model.cells(tree)[0].id, select(2));
  assert.equal(byId(h.view.renderCell(), 'focus-panel-status'), null, 'background tab status is not the active terminal status');
  h.state.agents.push({ address: 't2', status: 'blocked' });
  assert.equal(byId(h.view.renderCell(), 'focus-panel-status').styles.tooltip, 'Needs you');
  h.state.terminals[1].state = 'offline';
  assert.equal(byId(h.view.renderCell(), 'focus-panel-status'), null, 'offline status must not linger');
  assert.equal(byId(harness('cell').view.renderCell(), 'focus-panel-status'), null, 'empty panels have no status');
});

test('fullscreen footer shows terminal status but overview has no misleading single-terminal status', () => {
  const h = harness('zoom-footer', model.createLayout(), {
    props: { role: 'zoom-footer', terminal: 't1' }, agents: [{ address: 't1', status: 'working' }],
  });
  assert.ok(byId(h.view.renderZoomFooter(), 'focus-status-spinner'));
  h.state.agents[0].status = 'idle';
  assert.equal(byId(h.view.renderZoomFooter(), 'focus-panel-status'), null);
  h.state.agents[0].status = 'working';
  h.state.props.mode = 'overview';
  assert.equal(byId(h.view.renderZoomFooter(), 'focus-panel-status'), null);
});

test('action overlay lets the mod handle Escape instead of host dismissal', async () => {
  const h = harness('toolbar');
  h.state.tasks[0]();
  h.state.commandWaiters.shift()('actions');
  await Promise.resolve();
  assert.equal(h.state.overlays.at(-1).props.role, 'actions');
  assert.equal(h.state.overlays.at(-1).kind, 'window');
  assert.equal(h.state.overlays.at(-1).frame, 'none');
});

function actionsTabHarness() {
  let tree = model.createLayout(1, 1, [select(1)]);
  tree = model.addTab(tree, model.cells(tree)[0].id, select(2));
  const runtime = { tree, shared: new Map([['layout', 'focus-view']]), visible: true, focused: { terminal: 't2' } };
  const toolbar = harness('toolbar', tree, { runtime });
  while (toolbar.state.deferred.length) toolbar.state.deferred.shift()();
  const actions = harness('actions', tree, { runtime });
  while (actions.state.deferred.length) actions.state.deferred.shift()();
  return { runtime, toolbar, actions };
}

for (const command of ['tab-next', 'tab-prev']) {
  for (const search of [false, true]) {
    test(`actions retain ${search ? 'search input' : 'menu'} focus after ${command} host handoff`, async () => {
      const { runtime, toolbar, actions } = actionsTabHarness();
      if (search) {
        actions.view.renderActions().events.on_key_down({ key: '/' }, actions.cx);
        actions.input.text = 'cell';
        actions.input.handlers.change({}, actions.cx);
      }
      toolbar.state.tasks[0]();
      toolbar.state.commandWaiters.shift()(command);
      await Promise.resolve();
      assert.equal(model.selection(model.cells(runtime.tree)[0]).terminal, 't1');
      toolbar.state.deferred.shift()();
      assert.equal(runtime.keyboard, 't1', 'deferred pane.focus reproduces the lost overlay focus');
      actions.view.render();
      actions.view.render();
      assert.equal(actions.state.deferred.length, 1, 'rerenders deduplicate the one-shot request');
      actions.state.deferred.shift()();
      assert.equal(runtime.keyboard, `dialog:${search ? 'input' : 'handle'}`);
      assert.equal(actions.view.filter, search ? 'cell' : '');
      assert.equal(runtime.shared.get('focus-view.actions-focus'), null);
      actions.view.render();
      assert.equal(actions.state.deferred.length, 0, 'no recurring focus work');
      if (!search) {
        actions.view.render().events.on_key_down({ key: 'c' }, actions.cx);
        assert.equal(actions.view.actionMenu, 'cell', 'menu accepts keyboard commands after handoff');
      }
    });
  }
}

test('closed actions never reclaim focus before or after a queued tab handoff', () => {
  for (const hostClose of [false, true]) for (const afterHandoff of [false, true]) {
    const { runtime, toolbar, actions } = actionsTabHarness();
    toolbar.view.cycleTab(1);
    if (afterHandoff) {
      toolbar.state.deferred.shift()();
      actions.view.render();
    }
    actions.view.close(hostClose ? actions.cx : undefined);
    while (toolbar.state.deferred.length) toolbar.state.deferred.shift()();
    while (actions.state.deferred.length) actions.state.deferred.shift()();
    actions.view.render();
    assert.equal(runtime.keyboard, 't1');
    assert.equal(runtime.shared.get('focus-view.actions-owner'), null);
    assert.equal(runtime.shared.get('focus-view.actions-focus'), null);
    assert.equal(actions.state.deferred.length, 0);
  }
});

test('rapid tab handoffs invalidate old requests and respect actions ownership', () => {
  const { runtime, toolbar, actions } = actionsTabHarness();
  toolbar.view.cycleTab(1);
  toolbar.view.cycleTab(-1);
  toolbar.state.deferred.shift()();
  assert.equal(runtime.shared.get('focus-view.actions-focus'), null, 'stale handoff publishes nothing');
  toolbar.state.deferred.shift()();
  actions.view.render();
  toolbar.view.cycleTab(1);
  toolbar.state.deferred.shift()();
  actions.state.deferred.shift()();
  assert.equal(runtime.keyboard, 't1', 'old request cannot reclaim focus after a newer handoff');
  actions.view.render();
  actions.state.deferred.shift()();
  assert.equal(runtime.keyboard, 'dialog:handle');
  const replacement = harness('actions', runtime.tree, { runtime, props: { role: 'actions', overlay: 'replacement' } });
  replacement.state.deferred.shift()();
  actions.view.close(actions.cx);
  assert.equal(runtime.shared.get('focus-view.actions-owner'), replacement.view.focusOwner);
  toolbar.view.cycleTab(1);
  toolbar.state.deferred.shift()();
  actions.view.render();
  replacement.view.render();
  replacement.state.deferred.shift()();
  assert.equal(runtime.keyboard, 'replacement:handle');
});

test('queued actions refocus does not steal focus in hidden or departed windows', () => {
  for (const invalidate of [
    runtime => { runtime.visible = false; },
    runtime => { runtime.shared.set('layout', 'main'); },
    runtime => { runtime.shared.set('focus-view.panel-zoom', { overlay: 'zoom' }); },
  ]) {
    const { runtime, toolbar, actions } = actionsTabHarness();
    toolbar.view.cycleTab(1);
    toolbar.state.deferred.shift()();
    actions.view.render();
    invalidate(runtime);
    actions.state.deferred.shift()();
    assert.equal(runtime.keyboard, 't1');
    assert.equal(runtime.shared.get('focus-view.actions-focus'), null);
  }
});

test('Escape from Tabs and Cell returns to root without closing', () => {
  for (const shortcut of ['t', 'c']) {
    const h = harness('actions');
    const key = key => h.view.render().events.on_key_down({ key }, h.cx);
    key(shortcut);
    assert.ok(h.view.actionMenu);
    key('escape');
    assert.equal(h.view.actionMenu, null);
    assert.deepEqual(h.state.closed, []);
    key('escape');
    assert.deepEqual(h.state.closed, ['dialog']);
  }
});

test('action dialog uses jk navigation and slash-activated search', () => {
  const h = harness('actions');
  const key = value => h.view.renderActions().events.on_key_down({ key: value }, h.cx);
  assert.equal(h.view.searching, false);
  key('j'); key('k');
  assert.equal(h.view.at, 1);
  key('/');
  assert.equal(h.view.searching, true);
  key('j');
  assert.equal(h.view.at, 1, 'jk must remain text while searching');
  h.input.text = 'exit';
  h.input.handlers.change({}, h.cx);
  assert.deepEqual(h.view.actionEntries(), ['Exit']);
  key('escape');
  assert.equal(h.view.searching, false);
  assert.equal(h.state.handleFocused, true);
  key('enter');
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'main' } });
});

test('Exit is last and leaves Focus View via click or search submit', () => {
  for (const method of ['click', 'submit']) {
    const h = harness('actions');
    h.state.shared.set('focus-view.return-layout', 'terminals');
    assert.deepEqual(h.view.actionEntries(), ['Focus on next (0)', 'Overview', 'Tabs', 'Cell', 'Exit']);
    assert.equal(h.view.actionEntries().at(-1), 'Exit');
    if (method === 'click') h.click('focus-action-4');
    else { h.view.at = 4; h.input.handlers.submit({}, h.cx); }
    assert.deepEqual(h.state.closed, ['dialog']);
    assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'terminals' } });
  }
});

test('menu indicators distinguish submenus from terminal actions', () => {
  const h = harness('actions');
  const indicator = index => byId(h.view.renderActions(), `focus-action-indicator-${index}`)._node.children[0]._node.asset;
  const label = index => byId(h.view.renderActions(), `focus-action-label-${index}`)._node.children[0];
  assert.equal(indicator(0), 'mods/focus-view/icons/crosshair.svg');
  assert.equal(indicator(1), 'mods/focus-view/icons/columns-2-plus-right.svg');
  assert.equal(indicator(2), 'mods/focus-view/icons/chevron-right.svg');
  assert.equal(indicator(3), 'mods/focus-view/icons/chevron-right.svg');
  assert.equal(indicator(4), 'mods/focus-view/icons/log-out.svg');
  assert.equal(label(0), 'Focus on next (0) ...');
  assert.equal(label(1), 'Overview ...');
  assert.equal(label(2), '[Tabs]');
  assert.equal(label(3), '[Cell]');
  assert.equal(label(4), 'Exit ...');
  const row = byId(h.view.renderActions(), 'focus-action-2')._node.children[0]._node.children[0];
  assert.equal(row._node.children[0]._node.id, 'focus-action-indicator-2');
  assert.equal(row._node.children[1]._node.id, 'focus-action-label-2');
  h.click('focus-action-2');
  assert.equal(indicator(0), 'mods/focus-view/icons/plus.svg');
  assert.equal(label(0), 'New Tab ...');
});

test('tab map appears only under Tabs and follows the active tab through moves', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id, null);
  tree = model.addTab(tree, id, select(2));
  const h = harness('actions', tree, { theme: { accent: '#aabbcc', muted: '#888888', popover: '#111111' } });
  assert.equal(byId(h.view.renderActions(), 'focus-tab-map'), null);
  h.view.setActionMenu('tabs', h.cx);
  const check = active => {
    const rendered = h.view.renderActions();
    const map = byId(rendered, 'focus-tab-map');
    assert.ok(map);
    assert.equal(rendered._node.children.at(-1), map);
    const squares = byId(rendered, 'focus-tab-map-squares');
    assert.equal(squares._node.children.length, 3);
    assert.ok(Object.hasOwn(squares.styles, 'justify_center'));
    assert.equal(map.styles.bg, '#111111');
    assert.equal(byId(rendered, 'focus-actions-card').styles.bg, '#111111');
    assert.equal(rendered.styles.bg, undefined);
    for (let index = 0; index < 3; index++) {
      const square = byId(rendered, `focus-tab-map-${index}`);
      assert.equal(square.styles.bg, index === active ? '#aabbcc' : '#111111');
      assert.equal(square.styles.tooltip, `Tab ${index + 1}${index === active ? ' (current)' : ''}`);
    }
  };
  check(2);
  h.view.chooseAction('Move right', h.cx);
  check(0);
  h.view.chooseAction('Move left', h.cx);
  check(2);
  h.view.setActionMenu('cell', h.cx);
  assert.equal(byId(h.view.renderActions(), 'focus-tab-map'), null);
  const single = harness('actions');
  single.view.setActionMenu('tabs', single.cx);
  assert.equal(byId(single.view.renderActions(), 'focus-tab-map-squares')._node.children.length, 1);
});

test('Tabs move actions reorder the active tab, wrap, and retain dialog focus', () => {
  for (const method of ['click', 'key']) {
    let tree = model.createLayout(2, 1, [select(1), select(4)]);
    const id = model.cells(tree)[0].id;
    tree = model.addTab(tree, id, select(2));
    tree = model.addTab(tree, id, select(3));
    const h = harness('actions', tree);
    h.view.setActionMenu('tabs', h.cx);
    const move = right => {
      if (method === 'click') h.click(`focus-action-${right ? 3 : 1}`);
      else h.view.renderActions().events.on_key_down({ key: right ? '>' : '<', modifiers: { shift: true } }, h.cx);
    };
    move(true);
    assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, id)), [select(3), select(1), select(2)]);
    move(true);
    assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, id)), [select(1), select(3), select(2)]);
    move(false);
    move(false);
    const cell = model.findCell(h.state.tree, id);
    assert.deepEqual(model.panelTabs(cell), [select(1), select(2), select(3)]);
    assert.equal(model.activeTab(cell), 2);
    assert.deepEqual(model.selection(cell), select(3));
    assert.deepEqual(model.panelTabs(model.cells(h.state.tree)[1]), [select(4)]);
    assert.equal(h.view.actionMenu, 'tabs');
    assert.equal(h.state.handleFocused, true);
    assert.deepEqual(h.state.closed, []);
    assert.deepEqual(h.state.overlays, []);
  }
});

test('Tabs submenu opens with T or click; New Tab uses N or click', () => {
  for (const method of ['click', 'key']) {
    const tree = model.createLayout(2, 1, [select(1), select(2)]);
    const h = harness('actions', tree);
    const id = h.state.props.cell;
    if (method === 'click') h.click('focus-action-2');
    else h.view.renderActions().events.on_key_down({ key: 't' }, h.cx);
    assert.deepEqual(h.view.actionEntries(), ['New Tab', 'Move left', 'Move', 'Move right', 'Close']);
    assert.deepEqual(h.state.closed, []);
    if (method === 'click') h.click('focus-action-0');
    else h.view.renderActions().events.on_key_down({ key: 'n' }, h.cx);
    const cell = model.findCell(h.state.tree, id);
    assert.deepEqual(model.panelTabs(cell), [select(1), null]);
    assert.equal(model.activeTab(cell), 1);
    assert.deepEqual(model.panelTabs(model.cells(h.state.tree)[1]), [select(2)]);
    assert.equal(h.state.overlays.at(-1).props.role, 'picker');
    assert.equal(h.state.overlays.at(-1).props.cell, id);
    assert.deepEqual(h.state.closed, ['dialog']);
  }
  const h = harness('actions');
  const key = value => h.view.renderActions().events.on_key_down({ key: value }, h.cx);
  key('n');
  assert.equal(h.state.overlays.length, 0);
  h.view.searching = true;
  key('t');
  assert.equal(h.view.actionMenu, null);
  h.view.searching = false;
  key('t');
  key('/');
  key('n');
  assert.equal(h.state.overlays.length, 0);
  key('escape');
  assert.equal(h.view.actionMenu, 'tabs');
  key('escape');
  assert.equal(h.view.actionMenu, null);
  assert.deepEqual(h.state.closed, []);
  assert.deepEqual(h.state.calls, []);
});

test('Focus attention serves FIFO episodes across hidden tabs without repeating blocked agents', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id, select(2));
  const h = harness('toolbar', tree, { agents: [
    { address: 't1', status: 'blocked', since: 10 },
    { address: 't2', status: 'done', since: 20 },
  ] });
  h.view.focusAttention();
  assert.equal(model.selection(model.findCell(h.state.tree, id)).terminal, 't1');
  h.state.deferred.splice(0).forEach(callback => callback());
  h.view.focusAttention();
  assert.equal(model.selection(model.findCell(h.state.tree, id)).terminal, 't2');
  h.state.deferred.splice(0).forEach(callback => callback());
  const calls = h.state.calls.length;
  h.view.focusAttention();
  assert.equal(h.state.calls.length, calls);
  h.state.agents[0].since = 30;
  h.view.focusAttention();
  assert.equal(model.selection(model.findCell(h.state.tree, id)).terminal, 't1');
});

test('attention ignores offline, resolved, and non-board terminals', () => {
  const h = harness('toolbar', model.createLayout(1, 1, [select(1)]), {
    agents: [{ address: 't1', status: 'working', since: 1 }, { address: 't2', status: 'blocked', since: 2 }],
  });
  h.state.shared.set('focus-view.attention-served', { t1: 'old', deleted: 'old' });
  h.view.focusAttention();
  assert.deepEqual(h.state.calls, []);
  assert.deepEqual(h.state.shared.get('focus-view.attention-served'), {});
  h.state.agents[0].status = 'blocked';
  h.state.terminals[0].state = 'closed';
  h.view.focusAttention();
  assert.deepEqual(h.state.calls, []);
});

test('F dispatches attention navigation only outside search', () => {
  const h = harness('actions', model.createLayout(1, 1, [select(1)]), {
    agents: [{ address: 't1', status: 'blocked', since: 1 }],
  });
  h.view.searching = true;
  h.view.renderActions().events.on_key_down({ key: 'f' }, h.cx);
  assert.deepEqual(h.state.calls, []);
  h.view.searching = false;
  h.view.renderActions().events.on_key_down({ key: 'f' }, h.cx);
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.equal(h.state.calls.at(-1).command, 'focus-view.focus-attention');
});

test('Focus on next is first, counted live, and disabled when empty', () => {
  const h = harness('actions', model.createLayout(1, 1, [select(1)]), { theme: { dim: '#555' } });
  assert.equal(h.view.actionEntries()[0], 'Focus on next (0)');
  const disabled = byId(h.view.renderActions(), 'focus-action-0');
  assert.equal(disabled.events.on_click, undefined);
  assert.equal(disabled.styles.text_color, '#555');
  h.view.renderActions().events.on_key_down({ key: 'f' }, h.cx);
  h.view.chooseAction('Focus on next (0)');
  assert.deepEqual(h.state.calls, []);
  assert.deepEqual(h.state.closed, []);
  h.state.agents = [{ address: 't1', status: 'blocked', since: 1 }];
  assert.equal(h.view.actionEntries()[0], 'Focus on next (1)');
  assert.equal(typeof byId(h.view.renderActions(), 'focus-action-0').events.on_click, 'function');
  h.state.shared.set('focus-view.attention-served', { t1: JSON.stringify(['blocked', 1]) });
  assert.equal(h.view.actionEntries()[0], 'Focus on next (0)');
});

test('Ctrl+Q exits from the action menu, including while searching', () => {
  for (const searching of [false, true]) {
    const h = harness('actions');
    h.view.searching = searching;
    h.state.shared.set('focus-view.return-layout', 'terminals');
    h.view.renderActions().events.on_key_down({ key: 'q', modifiers: { control: false } }, h.cx);
    assert.deepEqual(h.state.calls, []);
    h.view.renderActions().events.on_key_down({ key: 'q', modifiers: { control: true } }, h.cx);
    assert.deepEqual(h.state.closed, ['dialog']);
    assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'terminals' } });
  }
});

test('action dialog handles empty results and closes on escape', () => {
  const h = harness('actions');
  h.input.text = 'missing';
  h.input.handlers.change({}, h.cx);
  h.view.renderActions().events.on_key_down({ key: 'enter' }, h.cx);
  assert.deepEqual(h.state.closed, []);
  h.view.renderActions().events.on_key_down({ key: 'escape' }, h.cx);
  assert.deepEqual(h.state.closed, ['dialog']);
});

test('single-tab panels have no indicators; small dots follow panel focus colors', () => {
  const tree = model.createLayout(1, 1, [select(1)]);
  const h = harness('cell', tree, { theme: { foreground: '#abcdef' } });
  assert.equal(byId(h.view.renderCell(), 'focus-tab-indicators'), null);
  h.state.tree = model.addTab(tree, model.cells(tree)[0].id, select(2));
  let dot = byId(h.view.renderCell(), 'focus-tab-0');
  assert.equal(dot.styles.text_size, 7);
  assert.equal(dot.styles.text_color, '#abcdef');
  assert.equal(dot.styles.opacity, 0.55);
  h.state.focused = { terminal: 't2' };
  dot = byId(h.view.renderCell(), 'focus-tab-0');
  assert.equal(dot.styles.text_color, model.ACTIVE_BORDER.color);
  assert.equal(dot.styles.opacity, 1);
});

test('dots precede the inward-facing title and status has an independent center lane', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id, select(2));
  const h = harness('cell', tree);
  let header = h.view.renderCell();
  const cluster = byId(header, 'focus-cell-title-cluster');
  assert.deepEqual(cluster._node.children.map(child => child._node.id), [
    'focus-tab-indicators', 'focus-cell-title',
  ]);
  assert.ok(byId(byId(header, 'focus-footer-right'), 'focus-cell-title'));
  assert.ok('justify_end' in byId(header, 'focus-footer-right').styles);
  assert.ok('flex_1' in byId(header, 'focus-footer-left').styles);
  assert.ok('flex_1' in byId(header, 'focus-footer-right').styles);
  h.view.headerHovered = true;
  header = h.view.renderCell();
  assert.equal(byId(header, 'focus-tab-balance'), null);
  assert.ok(byId(header, 'focus-tab-indicators'));
  assert.ok(byId(header, 'focus-cell-controls'));
});

test('title side follows weighted horizontal position, including nested splits', () => {
  let tree = model.createLayout(2, 1, [select(1), select(2)]);
  let [left, right] = model.cells(tree);
  tree = model.switchTab(model.addTab(tree, left.id, null), left.id, -1);
  tree = model.switchTab(model.addTab(tree, right.id, null), right.id, -1);
  assert.equal(model.titleSide(tree, left.id), 'right');
  assert.equal(model.titleSide(tree, right.id), 'left');
  for (const [cell, side] of [[left, 'right'], [right, 'left']]) {
    const h = harness('cell', tree, { props: { role: 'cell', cell: cell.id }, agents: [{ address: model.selection(cell).terminal, status: 'working' }] });
    const footer = h.view.renderCell();
    assert.ok(byId(byId(footer, `focus-footer-${side}`), 'focus-cell-title'));
    assert.ok(byId(byId(footer, 'focus-footer-center'), 'focus-status-spinner'));
    assert.deepEqual(byId(footer, 'focus-cell-title-cluster')._node.children.map(child => child._node.id),
      side === 'left' ? ['focus-cell-title', 'focus-tab-indicators'] : ['focus-tab-indicators', 'focus-cell-title']);
    h.view.headerHovered = true;
    const hovered = h.view.renderCell();
    assert.ok(byId(byId(hovered, `focus-footer-${side}`), 'focus-cell-controls'));
    assert.ok(byId(byId(hovered, `focus-footer-${side === 'left' ? 'right' : 'left'}`), 'focus-cell-title'));
    assert.equal(byId(byId(hovered, `focus-footer-${side}`), 'focus-cell-title'), null);
    const controls = byId(hovered, 'focus-cell-controls');
    assert.deepEqual(controls._node.children.map(child => child._node.id), [
      'focus-tab-indicators', 'focus-split-left', 'focus-split-x', 'focus-split-up', 'focus-split-y',
    ]);
    const opposite = byId(hovered, `focus-footer-${side === 'left' ? 'right' : 'left'}`);
    assert.deepEqual(byId(opposite, 'focus-cell-source-controls')._node.children.map(child => child._node.id), [
      'focus-cell-title-wrap', 'focus-replace', 'focus-fold', 'focus-cell-menu',
    ]);
    assert.equal(byId(opposite, 'focus-tab-indicators'), null);
    assert.ok(byId(byId(hovered, 'focus-footer-center'), 'focus-status-spinner'));
  }
  tree = model.splitCell(tree, right.id, 'down');
  for (const cell of model.cells(tree).slice(1)) assert.equal(model.titleSide(tree, cell.id), 'left');
  // Uneven splits may cross the midpoint; use their centers rather than column indices.
  const row = tree.children[1].children[0];
  row.children[0].size = { weight: 1 };
  row.children[1].size = { weight: 4 };
  assert.equal(model.titleSide(tree, left.id), 'right');
  assert.equal(model.titleSide(tree, right.id), 'left');
  assert.equal(model.titleSide(model.createLayout(1, 1), 'missing'), 'right');
});

test('panel dots switch only that panel and focus the selected session', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id, select(2));
  const h = harness('cell', tree, { focused: { terminal: 't2' } });
  const footer = h.view.renderCell();
  assert.deepEqual(byId(footer, 'focus-tab-0')._node.children, ['○']);
  assert.deepEqual(byId(footer, 'focus-tab-1')._node.children, ['●']);
  h.click('focus-tab-0');
  assert.equal(model.selection(model.cells(h.state.tree)[0]).terminal, 't1');
  assert.equal(h.state.calls.at(-1).command, 'layout.set', 'focus waits for the replacement body to mount');
  h.state.deferred.pop()();
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't1' } });
  h.view.headerHovered = true;
  assert.ok(byId(h.view.renderCell(), 'focus-tab-indicators'));
});

test('tab switching preserves the active border while focus is between terminal views', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id, select(2));
  const h = harness('cell', tree, { focused: { terminal: 't2' } });
  h.view.cycleTab(-1, id);
  h.state.focused = null; // outgoing body detached; replacement not mounted yet
  h.view.syncFocusBorder();
  assert.equal(h.view.activeCell().id, id);
  assert.equal(model.findCell(h.state.tree, id).border.color, model.ACTIVE_BORDER.color);
  assert.equal(byId(h.view.renderCell(), 'focus-cell-title').styles.opacity, 1);
  assert.equal(h.state.calls.filter(call => call.command === 'layout.set').length, 1);
  h.state.deferred.pop()();
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't1' } });
  h.state.focused = { terminal: 't1' };
  h.view.syncFocusBorder();
  assert.equal(model.findCell(h.state.tree, id).border.color, model.ACTIVE_BORDER.color);
});

test('rapid tab switching discards stale deferred focus and does not refocus after leaving', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id, select(2));
  const h = harness('cell', tree, { focused: { terminal: 't2' } });
  h.view.cycleTab(-1, id);
  h.view.cycleTab(1, id);
  h.state.deferred.shift()();
  assert.equal(h.state.calls.filter(call => call.command === 'pane.focus').length, 0);
  h.state.deferred.shift()();
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't2' } });
  h.view.cycleTab(-1, id);
  h.state.shared.set('layout', 'main');
  h.state.deferred.shift()();
  assert.equal(h.state.calls.filter(call => call.command === 'pane.focus').length, 1);
});

test('tab commands wrap, handle empty tabs, and ignore hidden windows and zoom', async () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id);
  const h = harness('toolbar', tree);
  h.state.shared.set('focus-view.active-cell', id);
  h.state.tasks[0]();
  h.state.commandWaiters.shift()('tab-next');
  await Promise.resolve();
  assert.equal(model.selection(model.cells(h.state.tree)[0]).terminal, 't1');
  h.state.deferred.pop()();
  assert.equal(h.state.calls.at(-1).args.terminal, 't1');
  h.state.calls = [];
  h.state.visible = false;
  h.view.cycleTab(1);
  h.state.visible = true;
  h.state.shared.set('focus-view.panel-zoom', { overlay: 'zoom' });
  h.view.cycleTab(1);
  assert.deepEqual(h.state.calls, []);
});

test('overview lays out all tabs in pairs without changing the saved board', async () => {
  for (const count of [2, 3, 4, 5, 6]) {
    let tree = model.createLayout(1, 1, [select(1)]);
    const id = model.cells(tree)[0].id;
    for (let i = 2; i <= count; i++) tree = model.addTab(tree, id, select(i));
    const h = harness('toolbar', tree, { focused: { terminal: `t${count}` } });
    const before = structuredClone(tree);
    h.state.tasks[0]();
    h.state.commandWaiters.shift()('toggle-overview');
    await Promise.resolve();
    const spec = h.state.overlays.at(-1);
    assert.equal(spec.modal, true);
    const rows = spec.layout.children.slice(0, -1);
    assert.equal(rows.length, Math.ceil(count / 2));
    assert.ok(rows.every(row => row.type === 'row' && row.size.weight === 1));
    assert.deepEqual(rows.map(row => row.children.length), Array.from({ length: Math.ceil(count / 2) }, (_, i) => Math.min(2, count - i * 2)));
    assert.deepEqual(rows.flatMap(row => row.children.map(child => child.content.terminal)), Array.from({ length: count }, (_, i) => `t${i + 1}`));
    h.view.cycleTab(1);
    h.view.navigate('left');
    assert.deepEqual(h.state.calls, []);
    h.view.toggleOverview();
    assert.equal(h.state.closed.at(-1), 'overlay-1');
    assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
    assert.equal(h.state.tree, tree);
    assert.deepEqual(h.state.tree, before);
  }
});

test('overview supports empty tabs and footer restoration', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id);
  const h = harness('toolbar', tree);
  h.state.shared.set('focus-view.active-cell', id);
  h.view.toggleOverview();
  assert.equal(h.state.overlays[0].layout.children[0].children[1].content.props.role, 'overview-empty');
  h.view.renderToolbar();
  assert.equal(h.state.closed.length, 0);
  const footer = harness('zoom-footer', tree, { shared: h.state.shared,
    props: { role: 'zoom-footer', mode: 'overview', overlay: 'overlay-1' } });
  footer.click('focus-zoom-restore');
  assert.deepEqual(footer.state.closed, ['overlay-1']);
});

test('picker rejects sessions held in inactive tabs', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  tree = model.addTab(tree, model.cells(tree)[0].id, select(2));
  const h = harness('picker', tree);
  assert.equal(h.view.disabledReason({ choice: select(1) }), 'Already in this view');
  assert.equal(h.view.disabledReason({ choice: select(2) }), '');
});

test('zoom uses a fullscreen terminal overlay without hiding or replacing the board', async () => {
  const tree = model.createLayout(2, 2, [select(1), select(2)]);
  tree.children[1].children[0].size = { weight: 3 };
  tree.children[1].children[1].size = { weight: 2 };
  const h = harness('toolbar', tree, { focused: { terminal: 't2' } });
  const before = structuredClone(h.state.tree);
  h.state.tasks[0]();
  for (let i = 0; i < 3; i++) {
    h.state.commandWaiters.shift()('toggle-zoom');
    await Promise.resolve();
    const spec = h.state.overlays.at(-1);
    assert.equal(spec.kind, 'dialog');
    assert.equal(spec.modal, true);
    assert.equal(spec.frame, 'none');
    assert.equal(spec.width, 1);
    assert.equal(spec.height, 1);
    assert.deepEqual(spec.layout.children[0].content, { terminal: 't2' });
    assert.equal(spec.layout.children[1].content.props.role, 'zoom-footer');
    assert.equal(h.state.tree, tree, 'keep the original board mounted');
    assert.deepEqual(h.state.tree, before);
    h.view.navigate('left');
    assert.equal(h.state.calls.length, i, 'do not navigate the board beneath fullscreen');
    h.state.commandWaiters.shift()('toggle-zoom');
    await Promise.resolve();
    assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't2' } });
    assert.equal(h.state.closed.at(-1), `overlay-${i + 1}`);
    assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
  }
  assert.ok(h.state.calls.every(call => call.command === 'pane.focus'), 'never mutate board layout for zoom');
  assert.deepEqual(h.state.tree, before);
});

test('zoom ignores unrelated focus and background windows; edits and leaving restore the board', () => {
  const h = harness('toolbar', model.createLayout(2, 1, [select(1), select(2)]));
  h.state.focused = { terminal: 'unrelated' };
  h.view.toggleZoom();
  assert.equal(h.state.calls.length, 0);
  h.state.focused = { terminal: 't1' };
  h.state.visible = false;
  h.view.toggleZoom();
  assert.equal(h.state.calls.length, 0);
  h.state.visible = true;
  h.view.toggleZoom();
  h.view.change(tree => model.renameCell(tree, model.cells(tree)[0].id, 'Renamed'), h.cx);
  assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
  assert.ok(model.cells(h.state.tree).every(cell => !cell.hidden));
  h.view.toggleZoom();
  h.view.leave();
  assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
  assert.ok(model.cells(h.state.tree).every(cell => !cell.hidden));
});

test('zoom restoration preserves pre-existing hidden flags', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  model.cells(tree)[1].hidden = true;
  const before = structuredClone(tree);
  const h = harness('toolbar', tree, { focused: { terminal: 't1' } });
  h.view.toggleZoom();
  h.view.toggleZoom();
  assert.deepEqual(h.state.tree, before);
});

test('fullscreen footer restores the board, but a stale footer cannot close newer zoom', () => {
  const h = harness('zoom-footer', model.createLayout(2, 1, [select(1), select(2)]));
  h.state.shared.set('focus-view.panel-zoom', { overlay: 'dialog', terminal: 't1' });
  h.click('focus-zoom-restore');
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't1' } });
  h.state.shared.set('focus-view.panel-zoom', { overlay: 'newer', terminal: 't2' });
  h.click('focus-zoom-restore');
  assert.equal(h.state.shared.get('focus-view.panel-zoom').overlay, 'newer');
  assert.equal(h.state.calls.length, 1);
});

test('host dismissal clears zoom state and the next toggle opens fullscreen immediately', () => {
  const h = harness('toolbar', model.createLayout(2, 1, [select(1), select(2)]), { focused: { terminal: 't1' } });
  h.view.toggleZoom();
  const footer = harness('zoom-footer', h.state.tree, { shared: h.state.shared,
    props: { role: 'zoom-footer', overlay: 'overlay-1', terminal: 't1' } });
  footer.view.close(footer.cx);
  assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
  assert.deepEqual(footer.state.closed, [], 'lifecycle hook must not close recursively');
  h.view.navigate('right');
  assert.equal(h.state.calls.at(-1).args.terminal, 't2');
  h.view.toggleZoom();
  assert.equal(h.state.overlays.length, 2);
  assert.equal(h.state.shared.get('focus-view.panel-zoom').overlay, 'overlay-2');
  footer.view.close(footer.cx);
  assert.equal(h.state.shared.get('focus-view.panel-zoom').overlay, 'overlay-2', 'late teardown cannot clear a new zoom');
});

test('fullscreen footer closes independently after a host layout switch', () => {
  const h = harness('zoom-footer', model.createLayout(2, 1, [select(1), select(2)]));
  h.state.shared.set('focus-view.panel-zoom', { overlay: 'dialog', terminal: 't1' });
  h.state.shared.set('layout', 'main');
  h.view.renderZoomFooter();
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
  assert.deepEqual(h.state.calls, [], 'do not refocus terminals in the destination layout');
});

test('ending a zoomed terminal clears stale overlay state without rewriting the board', () => {
  const h = harness('toolbar', model.createLayout(2, 1, [select(1), select(2)]), { focused: { terminal: 't1' } });
  h.view.toggleZoom();
  h.state.terminals[0].state = 'ended';
  h.view.syncFocusBorder = () => {};
  h.view.renderToolbar();
  assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
  assert.deepEqual(h.state.closed, ['overlay-1']);
  assert.equal(h.state.calls.length, 0);
  h.state.focused = { terminal: 't2' };
  h.view.toggleZoom();
  assert.equal(h.state.overlays.at(-1).layout.children[0].content.terminal, 't2');
});

test('toolbar startup recovers boards hidden by the older zoom implementation', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const visibility = [];
  const walk = node => { visibility.push({ id: node.id }); for (const child of node.children || []) walk(child); };
  walk(tree.children[1]);
  const before = structuredClone(tree);
  model.cells(tree)[1].hidden = true;
  const h = harness('toolbar', tree);
  h.state.shared.set('focus-view.panel-zoom', { visibility });
  h.state.deferred.shift()();
  assert.deepEqual(h.state.tree, before);
  assert.equal(h.state.shared.get('focus-view.panel-zoom'), null);
});

test('top-edge reveal overlays the board without resizing it and slides away on exit', () => {
  const h = harness('toolbar');
  const before = JSON.stringify(h.state.tree);
  assert.equal(byId(h.view.render(), 'focus-grid'), null);
  const move = byId(h.view.render(), 'focus-toolbar').events.on_mouse_move;
  move({ bounds: { x: 0, y: 30, width: 1200, height: 4 } });
  move({ bounds: { x: 0, y: 30, width: 1200, height: 4 } });
  assert.equal(h.state.overlays.length, 1);
  assert.deepEqual(h.state.overlays[0], { mod: 'focus-view', props: { role: 'toolbar-panel' },
    kind: 'window', frame: 'none', at: { x: 0, y: 30 }, width: 1200, height: 44 });
  assert.equal(JSON.stringify(h.state.tree), before);
  assert.equal(h.state.calls.some(call => call.command === 'layout.resize'), false);
  const panel = harness('toolbar-panel');
  assert.ok(byId(panel.view.render(), 'focus-grid'));
  panel.state.deferred.shift()();
  assert.equal(panel.view.toolbarVisible, true);
  byId(panel.view.render(), 'focus-toolbar-overlay').events.on_hover(false, panel.cx);
  assert.equal(panel.view.toolbarVisible, false);
  assert.equal(panel.state.closed.length, 0, 'keep overlay mounted during slide-out');
  panel.state.deferred.shift()();
  assert.deepEqual(panel.state.closed, ['dialog']);
});

test('native theme colors stay live, including light themes and accent contrast', () => {
  const h = harness('empty', undefined, { theme: {
    background: '#ffffff', foreground: '#111111', chrome: '#eeeeee',
    accent: '#ffff00', accent_foreground: '#000000', blocked: '#aa0000',
  } });
  assert.equal(h.view.render().styles.bg, '#ffffff');
  assert.equal(h.view.button('accent', 'Add', () => {}, true, true).styles.text_color, '#000000');
  assert.equal(h.view.errorLine().styles.text_color, '#aa0000');
  h.state.props.role = 'toolbar';
  assert.equal(h.view.render().styles.bg, '#eeeeee');
  h.state.theme = { background: '#334455', chrome: '#445566' };
  assert.equal(h.view.render().styles.bg, '#445566');
  h.state.props.role = 'empty';
  assert.equal(h.view.render().styles.bg, '#334455');
  assert.deepEqual(h.view.colors(), h.state.theme, 'no private dark palette fills theme tokens');
});

test('cells declare a native focus border and upgrade saved layouts', () => {
  const tree = model.createLayout();
  for (const cell of model.cells(tree)) {
    assert.deepEqual(cell.focus, { border: { width: 2, color: '#a68b55' } });
    delete cell.focus;
  }
  const upgraded = model.normalizeLayout(tree);
  assert.ok(model.cells(upgraded).every(cell => cell.focus.border.color === '#a68b55' && cell.focus.border.width === 2));
  assert.ok(model.cells(tree).every(cell => !cell.focus));
});
test('New Terminal leads the picker and uses the first cell tab project, not the active tab', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  tree = model.addTab(tree, model.cells(tree)[0].id, select(2));
  const h = harness('picker', tree);
  h.state.spaces[0].tabs = [{ id: 'tab1', name: 'Tab 1' }];
  h.state.spaces.push({ id: 's2', name: 'Other', active: true, tabs: [{ id: 'tab2', name: 'Tab 2' }] });
  assert.equal(h.view.pickerEntries()[0].newTerminal, true);
  assert.equal(h.view.newTerminalSpace().id, 's1');
  h.view.filter = 'no matching existing terminals';
  h.input.handlers.submit({}, h.cx);
  assert.deepEqual(h.state.calls[0], { command: 'tab.new', args: { space: 's1', focus: false } });
  h.input.handlers.submit({}, h.cx);
  assert.equal(h.state.calls.length, 1, 'cannot create twice while waiting');
  h.state.spaces[0].tabs.push({ id: 'new-tab', name: '3' });
  h.state.panes.push({ tab: 'new-tab', terminal: 'new-term', title: 'Shell' });
  h.state.terminals.push({ address: 'new-term', state: 'live' });
  h.state.deferred.shift()();
  const cell = model.cells(h.state.tree)[0];
  assert.equal(model.panelTabs(cell)[0].terminal, 't1');
  assert.equal(model.selection(cell).terminal, 'new-term');
  assert.deepEqual(h.state.closed, [], 'keep picker open while the terminal mounts');
  assert.equal(h.state.calls.at(-1).command, 'layout.set');
  assert.equal(h.state.delays.at(-1), 150);
  h.input.handlers.submit({}, h.cx);
  assert.equal(h.state.deferred.length, 1, 'ignore duplicate submissions during the grace period');
  h.state.deferred.shift()();
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 'new-term' } });
  assert.ok(h.state.calls.some(call => call.command === 'focus-view.focus-assignment'));
  assert.equal(h.state.deferred.length, 0, 'no focus timer may belong to the closed picker');
  const toolbar = harness('toolbar', h.state.tree, { shared: h.state.shared, terminals: h.state.terminals, isChecking: true });
  toolbar.state.isChecking = false;
  toolbar.view.finishAssignmentFocus();
  assert.equal(toolbar.state.deferred.length, 1);
  toolbar.state.deferred.shift()();
  assert.deepEqual(toolbar.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 'new-term' } });
  assert.equal(toolbar.state.shared.get('focus-view.tab-focus'), null);
});

test('picker timers use their own live context after the submit handler expires', () => {
  const h = harness('picker', model.createLayout(1, 1, [select(1)]));
  let valid = true;
  const eventCx = { notify() { if (!valid) throw new Error('cx is not valid'); } };
  h.view.choose(h.view.pickerEntries()[0], eventCx);
  valid = false;
  h.state.spaces[0].tabs.push({ id: 'new-tab', name: 'New' });
  h.state.panes.push({ tab: 'new-tab', terminal: 'new-term', title: 'Shell' });
  h.state.terminals.push({ address: 'new-term', state: 'live' });
  assert.doesNotThrow(() => h.state.deferred.shift()());
  h.state.shared.set('focus-view.tab-focus', null);
  assert.doesNotThrow(() => h.state.deferred.shift()());
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.equal(h.view.error, '');
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 'new-term' } });
});

test('closing picker during mount wait cancels focus without undoing assignment', () => {
  const h = harness('picker', model.createLayout(1, 1, [select(1)]));
  h.view.choose(h.view.entries().find(entry => entry.choice.terminal === 't2'), h.cx);
  h.view.close();
  h.state.deferred.shift()();
  assert.equal(model.selection(model.cells(h.state.tree)[0]).terminal, 't2');
  assert.equal(h.state.shared.get('focus-view.tab-focus'), null);
  assert.ok(!h.state.calls.some(call => call.command === 'pane.focus' || call.command === 'focus-view.focus-assignment'));
});

test('terminal disconnect during mount wait keeps picker open with an error', () => {
  const h = harness('picker', model.createLayout(1, 1, [select(1)]));
  h.view.choose(h.view.entries().find(entry => entry.choice.terminal === 't2'), h.cx);
  h.state.terminals = [];
  h.state.deferred.shift()();
  assert.match(h.view.error, /unavailable/);
  assert.deepEqual(h.state.closed, []);
  assert.equal(h.view.assigningTerminal, false);
  assert.equal(h.state.shared.get('focus-view.tab-focus'), null);
});

test('closing cell tabs hands keyboard focus to the previous tab or empty cell', () => {
  for (const role of ['actions', 'cell-menu']) {
    for (const populated of [true, false]) {
      let tree = model.createLayout(1, 1, populated ? [select(1)] : []);
      if (populated) {
        tree = model.addTab(tree, model.cells(tree)[0].id, select(2));
        tree = model.addTab(tree, model.cells(tree)[0].id, { ...select(3) });
        tree = model.switchTab(tree, model.cells(tree)[0].id, -1);
      }
      const h = harness(role, tree);
      h.state.terminals.push({ address: 't3', state: 'live' });
      if (role === 'actions') {
        h.view.chooseAction('Close', h.cx);
        h.view.renderCloseTab().events.on_key_down({ key: 'enter' }, h.cx);
      } else h.click('focus-remove-tab');
      const cell = model.cells(h.state.tree)[0];
      assert.equal(model.selection(cell)?.terminal ?? null, populated ? 't1' : null);
      assert.equal(model.activeTab(cell), 0);
      assert.ok(h.state.calls.some(call => call.command === 'focus-view.focus-assignment'));
      const toolbar = harness('toolbar', h.state.tree, { shared: h.state.shared, isChecking: true });
      toolbar.state.isChecking = false;
      toolbar.view.finishAssignmentFocus();
      toolbar.state.deferred.shift()();
      if (populated) assert.deepEqual(toolbar.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't1' } });
      else {
        assert.equal(toolbar.state.handleFocused, true);
        assert.equal(toolbar.state.shared.get('focus-view.empty-focus').cell, cell.id);
      }
    }
  }
});

test('closed source terminal restores the previous cell tab and queues keyboard focus', () => {
  let tree = model.createLayout(1, 1, [select(1)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id, select(2));
  model.cells(tree)[0].children.shift();
  const h = harness('toolbar', tree, { isChecking: true });
  h.state.isChecking = false;
  h.state.shared.set('focus-view.active-cell', id);
  h.view.syncFocusBorder();
  assert.equal(model.selection(model.cells(h.state.tree)[0]).terminal, 't1');
  assert.ok(h.state.calls.some(call => call.command === 'focus-view.focus-assignment'));
  h.view.finishAssignmentFocus();
  h.state.deferred.shift()();
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't1' } });
});

test('assignment focus handoff preserves the new border and cancels stale targets', () => {
  const h = harness('picker', model.createLayout(1, 1, [select(1)]));
  h.view.choose(h.view.entries().find(entry => entry.choice.terminal === 't2'), h.cx);
  const pending = h.state.shared.get('focus-view.tab-focus');
  const toolbar = harness('toolbar', h.state.tree, { shared: h.state.shared, isChecking: true });
  toolbar.state.isChecking = false;
  toolbar.state.focused = { terminal: 't1' };
  toolbar.view.syncFocusBorder();
  assert.equal(toolbar.state.calls.length, 0, 'old focus must not trigger another layout replacement');
  assert.deepEqual(model.cells(toolbar.state.tree)[0].border, model.ACTIVE_BORDER);
  toolbar.view.finishAssignmentFocus();
  toolbar.state.shared.set('focus-view.tab-focus', { ...pending, token: 'newer-request' });
  toolbar.state.deferred.shift()();
  assert.equal(toolbar.state.calls.length, 0, 'a stale handoff must not steal focus');
});

test('New Terminal is disabled without a project and stops attaching after dismissal', () => {
  const empty = harness('picker');
  assert.ok(empty.view.disabledReason(empty.view.pickerEntries()[0]));
  const h = harness('picker', model.createLayout(1, 1, [select(1)]));
  h.view.choose(h.view.pickerEntries()[0], h.cx);
  h.view.close();
  h.state.deferred.shift()();
  assert.equal(h.state.deferred.length, 0);
  assert.equal(h.state.calls.length, 1);
});

test('picker sorts by recent use, then creation time, without losing search', () => {
  const h = harness('picker');
  h.state.terminals[0].created_ms = 100;
  h.state.terminals[1].created_ms = 200;
  assert.deepEqual(h.view.entries().map(entry => entry.choice.terminal), ['t2', 't1']);
  h.view.remember('t1');
  assert.equal(h.view.entries()[0].choice.terminal, 't1');
  h.state.focused = { terminal: 't2' };
  assert.equal(h.view.entries()[0].choice.terminal, 't2');
  h.view.filter = 'agent one';
  assert.deepEqual(h.view.entries().map(entry => entry.choice.terminal), ['t1']);
});
test('toolbar records focused terminals and successful additions update recent use', () => {
  const h = harness('toolbar');
  h.state.focused = { terminal: 't2' };
  h.view.render();
  assert.deepEqual(h.state.shared.get('focus-view.recent-terminals'), ['t2']);
  h.state.props.role = 'picker';
  h.view.choose(h.view.entries().find(entry => entry.choice.terminal === 't1'), h.cx);
  assert.deepEqual(h.state.shared.get('focus-view.recent-terminals'), ['t1', 't2']);
});

test('picker previews recent output and hovering changes selection without assigning', () => {
  const h = harness('picker');
  h.state.output = { t1: Array.from({ length: 30 }, (_, index) => `line ${index}`), t2: ['Agent two is running'] };
  assert.deepEqual(h.view.previewLines('t1'), h.state.output.t1.slice(-20));
  const tree = h.view.render();
  assert.ok(byId(tree, 'focus-preview'));
  byId(tree, 'focus-result-2').events.on_hover(true, h.cx);
  assert.equal(h.view.at, 2);
  assert.deepEqual(h.view.previewLines(h.view.pickerEntries()[h.view.at].choice.terminal), ['Agent two is running']);
  assert.equal(h.state.calls.length, 0);
  h.state.output = {};
  assert.equal(h.view.previewLines('t2'), null);
  assert.doesNotThrow(() => h.view.render());
});

test('cell footer has no focus dot and clicking its title focuses that terminal', () => {
  const h = harness('cell', model.createLayout(2, 1, [select(1), select(2)]));
  h.state.focused = { terminal: 't1' };
  assert.equal(byId(h.view.render(), 'focus-cell-active'), null);
  h.state.focused = { terminal: 't2' };
  assert.equal(byId(h.view.render(), 'focus-cell-active'), null);
  byId(h.view.render(), 'focus-cell-header').events.on_mouse_down({}, h.cx);
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't1' } });
});

test('panel footer hides controls until hovered and keeps the title visible', () => {
  const h = harness('cell', model.createLayout(1, 1, [select(1)]), { theme: { background: '#202020', chrome: '#303030', accent: '#8040c0' } });
  assert.equal(h.view.render().styles.bg, '#202020');
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.font_weight, 700);
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.font_family, 'JetBrains Mono');
  h.state.settings = { font_family: 'Custom Terminal Mono' };
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.font_family, 'Custom Terminal Mono');
  const title = byId(h.view.render(), 'focus-cell-title');
  assert.equal(title.styles.bg, '#80808026');
  assert.ok(byId(h.view.render(), 'focus-cell-title-wrap'));
  assert.equal(byId(h.view.render(), 'focus-cell-controls'), null);
  byId(h.view.render(), 'focus-cell-header').events.on_hover(true, h.cx);
  assert.ok(byId(h.view.render(), 'focus-cell-controls'));
  assert.equal(h.view.render().styles.bg, '#202020');
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.opacity, 0.55);
  byId(h.view.render(), 'focus-cell-header').events.on_hover(false, h.cx);
  assert.equal(byId(h.view.render(), 'focus-cell-controls'), null);
});

test('hover replaces custom title with live Herdr source path and restores it on leave', () => {
  const tree = model.createLayout(1, 1, [select(1)]);
  const named = model.renameCell(tree, model.cells(tree)[0].id, 'My agent');
  const h = harness('cell', named);
  const title = () => byId(h.view.render(), 'focus-cell-title')._node.children[0];
  assert.equal(title(), 'My agent');
  byId(h.view.render(), 'focus-cell-header').events.on_hover(true, h.cx);
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.font_weight, 700);
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.font_family, 'JetBrains Mono');
  assert.equal(title(), 'Project / Tab 1 · t1');
  h.state.spaces[0].name = 'Renamed project';
  h.state.spaces[0].tabs[0].name = 'Real tab name';
  assert.equal(title(), 'Renamed project / Real tab name · t1');
  assert.ok(byId(h.view.render(), 'focus-cell-controls'));
  byId(h.view.render(), 'focus-cell-header').events.on_hover(false, h.cx);
  assert.equal(title(), 'My agent');
});

test('active panel uses opaque focus-colored text without changing footer background', () => {
  const h = harness('cell', model.createLayout(1, 1, [select(1)]), {
    theme: { background: '#202020', chrome: '#303030', foreground: '#eeeeee' }, focused: { terminal: 't1' },
  });
  assert.equal(h.view.render().styles.bg, '#202020');
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.opacity, 1);
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.text_color, model.ACTIVE_BORDER.color);
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.bg, '#80808026');
  assert.equal(byId(h.view.render(), 'focus-cell-controls'), null);
  byId(h.view.render(), 'focus-cell-header').events.on_hover(true, h.cx);
  byId(h.view.render(), 'focus-cell-header').events.on_hover(false, h.cx);
  assert.equal(h.view.render().styles.bg, '#202020');
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.opacity, 1);
  h.state.focused = { terminal: 't2' };
  assert.equal(h.view.render().styles.bg, '#202020');
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.opacity, 0.55);
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.bg, '#80808026');
  assert.equal(byId(h.view.render(), 'focus-cell-title').styles.text_color, '#eeeeee');
  h.state.theme.background = '#ffffff';
  assert.equal(h.view.render().styles.bg, '#ffffff');
});

test('Rename opens a panel-only dialog and save/Enter update its displayed name', () => {
  const tree = model.createLayout(1, 1, [select(1)]);
  const menu = harness('cell-menu', tree);
  menu.click('focus-rename');
  assert.deepEqual(menu.state.overlays[0].props, { role: 'rename', cell: menu.state.props.cell });
  const h = harness('rename', tree);
  h.input.text = '  Build agent  ';
  h.click('focus-rename-save');
  assert.deepEqual(h.state.calls.map(call => call.command), ['layout.set']);
  assert.equal(model.selection(model.cells(h.state.tree)[0]).terminal, 't1');
  h.state.props.role = 'cell';
  assert.deepEqual(byId(h.view.render(), 'focus-cell-title')._node.children, ['Build agent']);
  const reopened = harness('rename', h.state.tree);
  assert.equal(reopened.input.text, 'Build agent');
  reopened.input.text = '';
  reopened.input.handlers.submit({}, reopened.cx);
  reopened.state.props.role = 'cell';
  assert.match(byId(reopened.view.render(), 'focus-cell-title')._node.children[0], /Project \/ Tab 1/);
  const canceled = harness('rename', h.state.tree);
  canceled.input.text = 'discard';
  canceled.click('focus-rename-cancel');
  assert.equal(canceled.state.calls.length, 0);
  assert.deepEqual(canceled.state.closed, ['dialog']);
  const stale = harness('rename', h.state.tree);
  stale.state.props.cell = 'deleted-cell';
  stale.input.text = 'cannot save';
  stale.click('focus-rename-save');
  assert.match(stale.view.error, /not found/);
  assert.equal(stale.state.calls.length, 0);
  assert.equal(stale.state.closed.length, 0);
});

test('shortcut leave command returns to previous layout and ignores stale toolbar commands', async () => {
  const h = harness('toolbar');
  h.state.shared.set('focus-view.return-layout', 'terminals');
  assert.equal(h.state.tasks.length, 1);
  h.state.tasks[0]();
  h.state.commandWaiters.shift()('leave');
  await Promise.resolve();
  assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'terminals' } });
  h.state.shared.set('layout', 'main');
  h.state.commandWaiters.shift()('leave');
  await Promise.resolve();
  assert.equal(h.state.calls.length, 1);
  h.state.shared.set('layout', 'focus-view');
  h.state.shared.set('focus-view.return-layout', 'deleted');
  h.state.commandWaiters.shift()('leave');
  await Promise.resolve();
  assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'main' } });
});

test('native empty cell opens the actual cross-space picker', () => {
  const h = harness('empty'); h.click('focus-add');
  assert.equal(h.state.overlays[0].mod, 'focus-view');
  assert.deepEqual(h.state.overlays[0].props, { role: 'picker', cell: h.state.props.cell });
});
test('native controls split and remove layout cells without issuing terminal lifecycle commands', () => {
  const h = harness('cell', model.createLayout(1, 1, [select(1)]));
  byId(h.view.render(), 'focus-cell-header').events.on_hover(true, h.cx);
  h.click('focus-split-x');
  assert.equal(model.cells(h.state.tree).length, 2);
  h.state.props.role = 'cell-menu'; h.click('focus-clear');
  assert.equal(model.selection(model.cells(h.state.tree)[0]), null);
  h.click('focus-remove');
  assert.equal(model.cells(h.state.tree).length, 1);
  assert.ok(h.state.calls.every(call => call.command === 'layout.set'));
});
test('native picker searches real catalog and assigns a terminal, not a tab selector', () => {
  const h = harness('picker');
  h.input.text = 'agent two'; h.input.handlers.change({}, h.cx);
  assert.equal(h.view.entries().length, 1);
  h.click('focus-result-1');
  assert.deepEqual(h.state.closed, []);
  h.state.deferred.shift()();
  const selected = model.selection(model.cells(h.state.tree)[0]);
  assert.equal(selected.terminal, 't2');
  assert.equal(selected.tabId, 'tab2');
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.ok(h.state.calls.every(call => ['layout.set', 'pane.focus', 'focus-view.focus-assignment'].includes(call.command)));
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't2' } });
});
test('picker revalidates terminal liveness and duplicate use at click time', () => {
  const h = harness('picker', model.createLayout(2, 1, [null, select(2)]));
  const stale = h.view.entries()[0];
  h.state.terminals = [];
  h.view.choose(stale, h.cx);
  assert.match(h.view.error, /unavailable/);
  assert.equal(h.state.calls.length, 0);
  h.state.terminals = [{ address: 't2', state: 'live' }];
  h.view.choose(h.view.entries()[1], h.cx);
  assert.match(h.view.error, /Already/);
  assert.equal(h.state.calls.length, 0);
});
test('native grid rejects lost assignments and applies an adequate grid', () => {
  const h = harness('grid', model.createLayout(2, 1, [select(1), select(2)]));
  h.click('focus-columns-1'); h.click('focus-rows-1'); h.click('focus-grid-apply');
  assert.match(h.view.error, /lose terminals/);
  assert.equal(h.state.closed.length, 0);
  h.click('focus-columns-2'); h.click('focus-rows-2'); h.click('focus-grid-apply');
  assert.equal(model.cells(h.state.tree).length, 4);
  assert.equal(model.cells(h.state.tree).filter(model.selection).length, 2);
  assert.deepEqual(h.state.closed, ['dialog']);
});
test('stale dialogs and non-focus layouts cannot be edited', () => {
  const h = harness('picker'); const entry = h.view.entries()[0];
  h.state.props.cell = 'deleted-cell'; h.view.choose(entry, h.cx);
  assert.match(h.view.error, /not found/); assert.equal(h.state.calls.length, 0);
  h.state.tree = { id: 'main' };
  h.view.change(model.addCell, h.cx);
  assert.match(h.view.error, /Invalid focus layout/); assert.equal(h.state.calls.length, 0);
});
test('focus-driven renders update enclosing borders without polling or redundant writes', () => {
  const h = harness('toolbar', model.createLayout(2, 1, [select(1), select(2)]));
  assert.equal(h.state.timers.length, 0);
  for (const terminal of ['t1', 't2', null]) {
    h.state.focused = terminal ? { terminal } : null;
    const before = h.state.calls.length;
    h.view.render();
    assert.deepEqual(model.cells(h.state.tree).map(cell => cell.border),
      ['t1', 't2'].map(value => value === terminal ? { width: 2, color: '#a68b55' } : { width: 2, color: 'border' }));
    assert.equal(h.state.calls.length, before + 1);
    h.view.render();
    assert.equal(h.state.calls.length, before + 1);
  }
  assert.ok(model.cells(h.state.tree).every(cell => cell.focus.border.color === '#a68b55' && cell.focus.border.width === 2));
});

test('toolbar upgrades flashy saved focus borders even while no panel is focused', () => {
  const tree = model.createLayout(1, 1, [select(1)]);
  const cell = model.cells(tree)[0];
  cell.border = { width: 1, color: 'border' };
  cell.focus.border = { width: 2, color: 'accent' };
  const h = harness('toolbar', tree);
  h.view.render();
  assert.deepEqual(model.cells(h.state.tree)[0].border, { width: 2, color: 'border' });
  assert.deepEqual(model.cells(h.state.tree)[0].focus.border, { width: 2, color: '#a68b55' });
});

test('toolbar shrinks saved footers even when border colors already match', () => {
  const tree = model.createLayout(1, 1, [select(1)]);
  model.cells(tree)[0].children[1].size.px = 36;
  const h = harness('toolbar', tree);
  h.view.render();
  assert.equal(model.cells(h.state.tree)[0].children[1].size.px, 22);
});

test('toolbar migrates saved top headers even when border colors already match', () => {
  const tree = model.createLayout(1, 1, [select(1)]);
  model.cells(tree)[0].children.reverse();
  const h = harness('toolbar', tree);
  h.view.render();
  assert.equal(model.cells(h.state.tree)[0].children[1].content.props.role, 'cell');
  const writes = h.state.calls.filter(call => call.command === 'layout.set').length;
  h.view.render();
  assert.equal(h.state.calls.filter(call => call.command === 'layout.set').length, writes);
});

test('native terminal closure is normalized on the next explicit edit', () => {
  const h = harness('toolbar', model.createLayout(2, 1, [select(1), select(2)]));
  const first = model.cells(h.state.tree)[0];
  first.children.splice(0, 1); // Native confirmed-closed remove_slot(bodyId).
  assert.equal(h.state.timers.length, 0);
  assert.equal(model.selection(model.findCell(h.view.current(), first.id)), null);
  assert.equal(model.cells(h.state.tree).length, 2);
  assert.equal(h.state.calls.length, 0);
  h.state.props.role = 'cell';
  byId(h.view.render(), 'focus-cell-header').events.on_hover(true, h.cx);
  h.click('focus-replace');
  assert.equal(h.state.overlays.at(-1).props.cell, first.id);
  h.click('focus-split-x');
  assert.equal(model.cells(h.state.tree).length, 3);
});
test('leaving and reopening restores the selected panel, not the host default', () => {
  const tree = model.createLayout(2, 1, [select(1), select(2)]);
  const first = harness('toolbar', tree);
  first.state.deferred.shift()();
  first.state.focused = { terminal: 't2' };
  first.view.render();
  assert.equal(first.state.shared.get('focus-view.active-terminal'), 't2');
  first.view.leave();
  first.state.shared.set('layout', 'main');
  const entry = harness(undefined, tree, { shared: first.state.shared, focused: { terminal: 'unrelated' } });
  assert.equal(entry.state.shared.get('focus-view.active-terminal'), 't2');
  entry.state.shared.set('layout', 'focus-view');
  const returned = harness('toolbar', tree, { shared: entry.state.shared, focused: { terminal: 't1' } });
  returned.view.render();
  assert.equal(returned.state.shared.get('focus-view.active-terminal'), 't2');
  returned.state.deferred.shift()();
  assert.deepEqual(returned.state.calls.filter(call => call.command === 'pane.focus'), [{ command: 'pane.focus', args: { terminal: 't2' } }]);
});
test('focus restoration ignores deleted or unavailable terminals and runs only inside Focus View', () => {
  const tree = model.createLayout(1, 1, [select(1)]);
  for (const [saved, current, terminals] of [
    ['t2', 'focus-view', [{ address: 't2', state: 'live' }]],
    ['t1', 'focus-view', [{ address: 't1', state: 'closed' }]],
    ['t1', 'main', [{ address: 't1', state: 'live' }]],
  ]) {
    const h = harness('toolbar', tree, { shared: new Map([['layout', current], ['focus-view.active-terminal', saved]]), terminals });
    h.state.deferred.shift()();
    assert.deepEqual(h.state.calls, current === 'focus-view'
      ? [{ command: 'layout.resize', args: { id: 'fv-toolbar', px: 4 } }] : []);
  }
});
test('entry point does not switch layouts during native checks', () => {
  const h = harness(undefined, model.createLayout(), { isChecking: true, shared: new Map([['layout', 'main']]) });
  assert.equal(h.state.calls.length, 0);
  assert.equal(h.state.closed.length, 0);
});

test('hotkey entry switches immediately with no confirmation and leave restores the original layout', () => {
  const h = harness(undefined, model.createLayout(), { shared: new Map([['layout', 'terminals']]) });
  assert.equal(byId(h.view.render(), 'focus-enter'), null);
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.equal(h.state.shared.get('focus-view.return-layout'), 'terminals');
  assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'focus-view' } });
  h.state.shared.set('layout', 'focus-view');
  h.state.props.role = 'toolbar'; h.click('focus-leave');
  assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'terminals' } });
});


test('navigation focuses empty cells, highlights them, and returns input to a terminal', () => {
  const tree = model.createLayout(3, 1, [select(1), null, select(2)]);
  const [left, empty, right] = model.cells(tree);
  const h = harness('toolbar', tree, { focused: { terminal: 't1' } });
  h.view.navigate('right');
  assert.equal(h.state.shared.get('focus-view.active-cell'), empty.id);
  assert.equal(h.state.handleFocused, true, 'remove keyboard input from the old terminal');
  assert.deepEqual(h.state.calls, [], 'never send an empty terminal address to pane.focus');
  h.view.renderToolbar();
  assert.equal(model.findCell(h.state.tree, empty.id).border.color, model.ACTIVE_BORDER.color);
  assert.equal(model.findCell(h.state.tree, left.id).border.color, 'border');
  const writes = h.state.calls.length;
  h.view.renderToolbar();
  assert.equal(h.state.calls.length, writes, 'no redundant layout writes');
  h.view.navigate('right');
  assert.equal(h.state.shared.get('focus-view.active-cell'), right.id);
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't2' } });
  assert.equal(h.state.handleFocused, false);
});

test('empty bodies and footers take real focus, and release it on a host terminal click', () => {
  for (const role of ['empty', 'cell']) {
    const tree = model.createLayout(2, 1, [null, select(1)]);
    const [empty, terminal] = model.cells(tree);
    const h = harness(role, tree, { focused: { terminal: 't1' } });
    const id = role === 'empty' ? 'focus-empty-cell' : 'focus-cell-header';
    byId(h.view.render(), id).events.on_mouse_down({}, h.cx);
    assert.equal(h.view.activeCell().id, empty.id);
    assert.equal(h.state.handleFocused, true);
    assert.equal(h.state.calls.length, 0);
    if (role === 'cell') assert.equal(byId(h.view.render(), 'focus-cell-title').styles.opacity, 1);
    // The host may still report the same last-terminal address after a click.
    h.state.handleFocused = false;
    h.view.render();
    assert.equal(h.view.activeCell().id, terminal.id);
    assert.equal(h.state.shared.get('focus-view.empty-focus'), null);
  }
});

test('empty focus ownership is cleared when its view closes or its cell is assigned', () => {
  const h = harness('empty');
  const id = model.cells(h.state.tree)[0].id;
  h.view.focusCell(id);
  h.view.close(h.cx);
  assert.equal(h.state.shared.get('focus-view.empty-focus'), null);
  h.view.focusCell(id);
  h.state.tree = model.assignCell(h.state.tree, id, select(1));
  h.view.activeCell();
  assert.equal(h.state.shared.get('focus-view.empty-focus'), null);
});

test('an entirely empty board supports directional focus and restores the remembered cell', () => {
  const tree = model.createLayout(2, 2);
  const entries = model.cells(tree);
  const h = harness('toolbar', tree);
  h.view.navigate('right');
  assert.equal(h.view.activeCell().id, entries[1].id);
  h.view.navigate('down');
  assert.equal(h.view.activeCell().id, entries[3].id);
  h.view.navigate('right');
  assert.equal(h.view.activeCell().id, entries[3].id, 'stop at the edge');
  h.view.navigate('left');
  assert.equal(h.view.activeCell().id, entries[2].id);
  const reopened = harness('toolbar', tree, { shared: h.state.shared });
  reopened.view.restoreFocus();
  assert.equal(reopened.view.activeCell().id, entries[2].id);
  assert.equal(reopened.state.handleFocused, true);
});

test('tab cycling from an empty cell stays in that cell rather than the previous terminal', () => {
  let tree = model.createLayout(2, 1, [select(1), select(2)]);
  const id = model.cells(tree)[1].id;
  tree = model.addTab(tree, id);
  const h = harness('toolbar', tree, { focused: { terminal: 't1' } });
  h.view.navigate('right');
  h.view.toggleZoom();
  assert.equal(h.state.overlays.length, 0, 'do not zoom the stale terminal');
  h.view.cycleTab(1);
  assert.equal(model.selection(model.findCell(h.state.tree, id)).terminal, 't2');
  h.state.deferred.pop()();
  assert.deepEqual(h.state.calls.at(-1), { command: 'pane.focus', args: { terminal: 't2' } });
});

test('toolbar receives directional commands and focuses only live board terminals', async () => {
  const h = harness('toolbar', model.createLayout(2, 1, [select(1), select(2)]), { focused: { terminal: 't1' } });
  h.state.tasks[0]();
  h.state.commandWaiters.shift()('go:right');
  await Promise.resolve();
  assert.deepEqual(h.state.calls, [{ command: 'pane.focus', args: { terminal: 't2' } }]);
  assert.equal(h.state.shared.get('focus-view.active-terminal'), 't2');
  h.state.calls = [];
  h.state.terminals[1].state = 'offline';
  h.view.navigate('right');
  h.view.navigate('left');
  h.view.navigate('bogus');
  assert.deepEqual(h.state.calls, []);
  h.state.shared.set('layout', 'main');
  h.state.commandWaiters.shift()('go:right');
  await Promise.resolve();
  assert.deepEqual(h.state.calls, []);
});


test('Cell Replace opens the existing picker with a pinned target, by shortcut or click', () => {
  for (const method of ['key', 'click']) {
    const h = harness('actions', model.createLayout(2, 1, [select(1), select(2)]));
    const id = h.state.props.cell;
    h.state.focused = { terminal: 't2' };
    const key = value => h.view.renderActions().events.on_key_down({ key: value }, h.cx);
    if (method === 'key') { key('c'); key('p'); }
    else { h.click('focus-action-3'); h.click('focus-action-0'); }
    assert.deepEqual(h.state.closed, ['dialog']);
    assert.equal(h.state.overlays.at(-1).props.role, 'picker');
    assert.equal(h.state.overlays.at(-1).props.cell, id);
    assert.equal(model.selection(model.findCell(h.state.tree, id)).terminal, 't1');
  }
});

test('Cell Rename opens the existing cell rename dialog with R or click', () => {
  for (const method of ['key', 'click']) {
    const h = harness('actions', model.createLayout(2, 1, [select(1), select(2)]));
    const id = h.state.props.cell;
    h.view.setActionMenu('tabs', h.cx);
    assert.equal(h.view.actionEntries().includes('Rename'), false);
    h.view.setActionMenu('cell', h.cx);
    assert.deepEqual(h.view.actionEntries(), ['Replace', 'Rename', 'Move']);
    if (method === 'key') h.view.renderActions().events.on_key_down({ key: 'r' }, h.cx);
    else h.click('focus-action-1');
    assert.deepEqual(h.state.closed, ['dialog']);
    assert.deepEqual(h.state.overlays.at(-1).props, { role: 'rename', cell: id });
    const dialog = harness('rename', h.state.tree);
    dialog.input.text = 'My cell';
    dialog.input.handlers.submit({}, dialog.cx);
    const header = model.findCell(dialog.state.tree, id).children.find(child => child.content?.props?.role === 'cell');
    assert.equal(header.content.props.name, 'My cell');
    assert.deepEqual(model.selection(model.findCell(dialog.state.tree, id)), select(1));
  }
});

test('Cell Move repeats Shift+hjkl, preserves tabs, ignores boundaries and exits back through Cell', () => {
  let tree = model.createLayout(2, 2, [select(1), select(2), select(3)]);
  const id = model.cells(tree)[0].id;
  tree = model.addTab(tree, id, select(4));
  tree = model.renameCell(tree, id, 'Pinned');
  const h = harness('actions', tree);
  h.state.focused = { terminal: 't2' };
  const key = (value, shift = false) => h.view.renderActions().events.on_key_down({ key: value, modifiers: { shift } }, h.cx);
  key('c'); key('m');
  assert.equal(h.view.movingCell, id);
  const original = JSON.stringify(h.state.tree);
  key('h', true);
  assert.equal(JSON.stringify(h.state.tree), original);
  key('l');
  assert.equal(JSON.stringify(h.state.tree), original);
  for (const [direction, index] of [['l', 1], ['j', 3], ['h', 2], ['k', 0]]) {
    key(direction, true);
    assert.equal(model.cells(h.state.tree)[index].id, id);
    assert.deepEqual(model.panelTabs(model.findCell(h.state.tree, id)), [select(1), select(4)]);
    assert.equal(h.view.movingCell, id);
    assert.ok(h.state.handleFocused);
    assert.equal(h.state.calls.filter(call => call.command === 'pane.focus').length, 0);
  }
  key('enter');
  assert.equal(h.view.actionMenu, 'cell');
  assert.equal(h.view.movingCell, null);
  key('m'); key('escape');
  assert.equal(h.view.actionMenu, 'cell');
  key('escape');
  assert.equal(h.view.actionMenu, null);
  assert.deepEqual(h.state.closed, []);
  key('escape');
  assert.deepEqual(h.state.closed, ['dialog']);
  for (const callback of h.state.deferred.splice(0)) callback();
  assert.equal(h.state.calls.at(-1).command, `focus-view.focus-cell:${id}`);
});

test('post-move empty-cell focus belongs to the surviving toolbar, not the dismissed menu', async () => {
  const tree = model.createLayout(2, 1);
  const id = model.cells(tree)[0].id;
  const actions = harness('actions', tree);
  actions.view.movedCell = id;
  actions.view.close();
  for (const callback of actions.state.deferred.splice(0)) callback();
  assert.equal(actions.state.shared.get('focus-view.empty-focus'), undefined);
  assert.equal(actions.state.calls.at(-1).command, `focus-view.focus-cell:${id}`);

  const board = harness('toolbar', tree);
  board.state.tasks[0]();
  board.state.commandWaiters.shift()(`focus-cell:${id}`);
  await Promise.resolve();
  assert.deepEqual(board.state.shared.get('focus-view.empty-focus'), { cell: id, owner: board.view.focusOwner });
  assert.ok(board.state.handleFocused);
});

test('Move handoffs do not steal focus from pickers or the next layout', () => {
  for (const action of ['Replace', 'New Tab', 'Exit', 'Focus on next']) {
    const h = harness('actions', model.createLayout(2, 1, [select(1)]));
    const key = (key, shift = false) => h.view.renderActions().events.on_key_down({ key, modifiers: { shift } }, h.cx);
    key('c'); key('m'); key('l', true); key('escape');
    h.view.pendingAttention = () => [{}];
    h.view.chooseAction(action, h.cx);
    for (const callback of h.state.deferred.splice(0)) callback();
    assert.equal(h.state.calls.filter(call => call.command === 'pane.focus').length, 0, action);
  }
});

test('Tabs Close confirms with Yes by default; Escape cancels', () => {
  for (const accept of [true, false]) {
    let tree = model.createLayout(1, 1);
    const id = model.cells(tree)[0].id;
    tree = model.assignCell(tree, id, select(1));
    tree = model.addTab(tree, id, select(2));
    const h = harness('actions', tree);
    h.view.setActionMenu('tabs', h.cx);
    h.view.render().events.on_key_down({ key: 'x' }, h.cx);
    assert.equal(h.view.confirmYes, true);
    assert.deepEqual(model.panelTabs(model.cells(h.state.tree)[0]), [select(1), select(2)]);
    assert.ok(byId(h.view.render(), 'focus-close-tab-yes'));
    h.view.render().events.on_key_down({ key: accept ? 'enter' : 'escape' }, h.cx);
    assert.deepEqual(model.panelTabs(model.cells(h.state.tree)[0]), accept ? [select(1)] : [select(1), select(2)]);
    assert.deepEqual(h.state.closed, accept ? ['dialog'] : []);
    if (!accept) {
      assert.equal(h.view.closeTabCell, null);
      assert.equal(h.view.actionMenu, 'tabs');
      h.view.render().events.on_key_down({ key: 'escape' }, h.cx);
      assert.equal(h.view.actionMenu, null);
      assert.deepEqual(h.state.closed, []);
      h.view.render().events.on_key_down({ key: 'escape' }, h.cx);
      assert.deepEqual(h.state.closed, ['dialog']);
    }
  }
});
