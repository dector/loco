// Interaction harness for the native view. The actual GPUI element contract is
// checked separately by check-native.py; these stubs only dispatch its callbacks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as model from '../native/mods/focus-view/model.js';

function element() {
  const node = { children: [], events: {}, id: null };
  let proxy;
  proxy = new Proxy(node, { get(target, key) {
    if (key in target && key !== 'children' && key !== 'id') return target[key];
    if (key === 'child') return child => { if (child) target.children.push(child); return proxy; };
    if (key === 'children') return children => { target.children.push(...children.filter(Boolean)); return proxy; };
    if (key === 'id') return value => { target.id = value; return proxy; };
    if (key === 'when') return (condition, callback) => condition ? callback(proxy) : proxy;
    if (key.startsWith('on_')) return (...args) => { target.events[key] = args.at(-1); return proxy; };
    if (key === '_node') return target;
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
const select = n => ({ terminal: `t${n}`, tabId: `tab${n}`, tabName: `Tab ${n}`, spaceName: 'Project', machine: null });
function harness(role, tree = model.createLayout()) {
  const state = {
    tree, calls: [], overlays: [], closed: [], timers: [], visible: true, isChecking: false, shared: new Map([['layout', 'focus-view']]),
    props: { role, cell: model.cells(tree)[0].id, overlay: 'dialog' },
    spaces: [{ id: 's1', name: 'Project', machine: null, tabs: [{ id: 'tab1', name: 'Tab 1' }, { id: 'tab2', name: 'Tab 2' }] }],
    panes: [{ tab: 'tab1', terminal: 't1', title: 'Agent one' }, { tab: 'tab2', terminal: 't2', title: 'Agent two' }],
    terminals: [{ address: 't1', state: 'live' }, { address: 't2', state: 'live' }],
  };
  const input = { handlers: {}, text: '', on(name, callback) { this.handlers[name] = callback; }, value() { return this.text; }, focus() {} };
  const imports = {
    View: class {}, div: element, h_flex: element, v_flex: element,
    Input: { new: element }, InputState: { new: () => input },
    theme: () => ({}), props: () => state.props, layout: () => state.tree,
    checking: () => state.isChecking, appWindow: () => ({ visible: state.visible }),
    layouts: () => ['main', 'terminals', 'focus-view'], spaces: () => state.spaces, panes: () => state.panes, terminals: () => state.terminals,
    run: (command, args) => { state.calls.push({ command, args }); if (command === 'layout.set') state.tree = args.layout; },
    shared: key => state.shared.get(key), setShared: (key, value) => state.shared.set(key, value),
    openOverlay: spec => state.overlays.push(spec), closeOverlay: id => state.closed.push(id), ...model,
  };
  const source = readFileSync(new URL('../native/mods/focus-view/main.js', import.meta.url), 'utf8')
    .split('\n').filter(line => !line.startsWith('import ')).join('\n').replace('export default class FocusView', 'return class FocusView');
  const FocusView = new Function(...Object.keys(imports), source)(...Object.values(imports));
  const view = new FocusView();
  const cx = { focus_handle: () => ({}), notify() {}, stop_propagation() {}, timer: { every: (_ms, callback) => state.timers.push(callback) } };
  view.init(state.props, cx);
  const click = id => {
    const node = byId(view.render(), id);
    assert.ok(node, `Expected native control ${id}`);
    assert.equal(typeof node.events.on_click, 'function', `Expected enabled control ${id}`);
    node.events.on_click({}, cx);
  };
  return { state, view, cx, input, click };
}

test('native empty cell opens the actual cross-space picker', () => {
  const h = harness('empty'); h.click('focus-add');
  assert.equal(h.state.overlays[0].mod, 'focus-view');
  assert.deepEqual(h.state.overlays[0].props, { role: 'picker', cell: h.state.props.cell });
});
test('native controls split and remove layout cells without issuing terminal lifecycle commands', () => {
  const h = harness('cell', model.createLayout(1, 1, [select(1)]));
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
  h.click('focus-result-0');
  const selected = model.selection(model.cells(h.state.tree)[0]);
  assert.equal(selected.terminal, 't2');
  assert.equal(selected.tabId, 'tab2');
  assert.deepEqual(h.state.closed, ['dialog']);
  assert.ok(h.state.calls.every(call => call.command === 'layout.set'));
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
test('native terminal closure leaves all controls usable before and after reconciliation', () => {
  const h = harness('toolbar', model.createLayout(2, 1, [select(1), select(2)]));
  const first = model.cells(h.state.tree)[0];
  first.children.splice(1, 1); // Native confirmed-closed remove_slot(bodyId).
  assert.equal(h.state.timers.length, 1);
  h.state.timers[0](h.cx);
  model.assertFocus(h.state.tree);
  assert.equal(model.selection(model.findCell(h.state.tree, first.id)), null);
  assert.equal(model.cells(h.state.tree).length, 2);
  assert.deepEqual(h.state.calls.map(call => call.command), ['layout.set']);
  h.state.timers[0](h.cx); // Idempotent: no repeated file writes or reattachments.
  assert.equal(h.state.calls.length, 1);
  h.state.props.role = 'cell';
  h.click('focus-replace');
  assert.equal(h.state.overlays.at(-1).props.cell, first.id);
  h.click('focus-split-x');
  assert.equal(model.cells(h.state.tree).length, 3);
});
test('lifecycle reconciliation is skipped in checks, while hidden, or in another layout', () => {
  const h = harness('toolbar');
  h.state.tree.resizable = true;
  h.state.isChecking = true; h.view.reconcile(h.cx);
  assert.equal(h.state.calls.length, 0);
  h.state.isChecking = false; h.state.visible = false; h.view.reconcile(h.cx);
  assert.equal(h.state.calls.length, 0);
  h.state.visible = true; h.state.tree = { id: 'main' }; h.view.reconcile(h.cx);
  assert.equal(h.state.calls.length, 0);
});
test('native launch and leave return to the original layout without changing keys or source tabs', () => {
  const h = harness('launch'); h.state.shared.set('layout', 'terminals');
  h.click('focus-enter');
  assert.equal(h.state.shared.get('focus-view.return-layout'), 'terminals');
  assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'focus-view' } });
  h.state.props.role = 'toolbar'; h.click('focus-leave');
  assert.deepEqual(h.state.calls.at(-1), { command: 'layout.switch', args: { name: 'terminals' } });
});
