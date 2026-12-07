import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { MOD, ROOT, MAX_CELLS, newCell, createLayout, cells, findCell, selection, splitCell, removeCell, assignCell, renameCell, reshape, addCell, assertFocus, normalizeLayout, catalog, panelTabs, activeTab, addTab, switchTab, moveTab, moveTabToCell, removeTab, usedTerminals, swapCells, relocateCell, mergeCells, moveCellToGroup, promoteCell, reorderCell, toggleFoldCell, isFolded, foldAxis } from '../native/mods/focus-view/model.js';

const chosen = n => ({ terminal: `machine/t${n}`, tabId: `tab${n}`, tabName: `Work ${n}`, spaceName: 'Project', machine: 'machine' });
test('moving tabs preserves legacy singles, empty slots, and immutable input', () => {
  const legacy = createLayout(1, 1, [chosen(1)]);
  const id = cells(legacy)[0].id;
  assert.deepEqual(moveTab(freeze(legacy), id, -1), legacy);
  let tree = addTab(legacy, id, null);
  tree = addTab(tree, id, chosen(2));
  const moved = moveTab(freeze(tree), id, 1);
  assert.deepEqual(panelTabs(cells(moved)[0]), [chosen(2), chosen(1), null]);
  assert.deepEqual(selection(cells(moved)[0]), chosen(2));
  assert.equal(activeTab(cells(moved)[0]), 0);
  assert.deepEqual(panelTabs(cells(tree)[0]), [chosen(1), null, chosen(2)]);
  const blank = switchTab(tree, id, -1);
  const blankMoved = moveTab(blank, id, -1);
  assert.deepEqual(panelTabs(cells(blankMoved)[0]), [null, chosen(1), chosen(2)]);
  assert.equal(selection(cells(blankMoved)[0]), null);
  for (const delta of [NaN, Infinity, 0.1, '1']) assert.throws(() => moveTab(tree, id, delta), /integer/);
  assert.throws(() => moveTab(tree, 'missing', 1), /not found/);
});

test('transferring a tab appends atomically and leaves a valid source cell', () => {
  const original = createLayout(2, 1, [chosen(1), chosen(2)]);
  const [source, destination] = cells(original).map(cell => cell.id);
  const moved = moveTabToCell(freeze(original), source, destination);
  assert.deepEqual(panelTabs(findCell(moved, source)), [null]);
  assert.deepEqual(panelTabs(findCell(moved, destination)), [chosen(2), chosen(1)]);
  assert.equal(activeTab(findCell(moved, destination)), 1);
  assert.deepEqual(selection(findCell(moved, destination)), chosen(1));
  assert.deepEqual(selection(findCell(original, source)), chosen(1));
  assertFocus(moved);
  const multi = addTab(original, source, chosen(3));
  const transferred = moveTabToCell(freeze(multi), source, destination);
  assert.deepEqual(panelTabs(findCell(transferred, source)), [chosen(1)]);
  assert.deepEqual(panelTabs(findCell(transferred, destination)), [chosen(2), chosen(3)]);
  const blank = moveTabToCell(addTab(original, source), source, destination);
  assert.deepEqual(panelTabs(findCell(blank, destination)), [chosen(2), null]);
  assert.deepEqual(moveTabToCell(original, source, source), original);
  assert.throws(() => moveTabToCell(original, source, 'missing'), /not found/);
  assert.throws(() => moveTabToCell(original, 'missing', destination), /not found/);
});

const addresses = layout => cells(layout).map(selection).filter(Boolean).map(s => s.terminal);
function freeze(value) {
  if (value && typeof value === 'object') { Object.freeze(value); Object.values(value).forEach(freeze); }
  return value;
}
function nodes(node) { return [node, ...(node.children || []).flatMap(nodes)]; }
function safety(layout) {
  assertFocus(layout);
  assert.equal(layout.id, ROOT);
  assert.equal(layout.children[1].id, 'fv-board');
  assert.equal(layout.title, 'Focus view');
  assert.equal('titlebar' in layout, false);
  const all = nodes(layout);
  assert.equal(new Set(all.map(n => n.id)).size, all.length);
  for (const node of all) {
    assert.ok(['row', 'column', 'block'].includes(node.type));
    if (node.children) assert.equal(node.resizable, !node.id.startsWith('fv-cell-') && node.id !== ROOT);
    if (node.border) assert.equal(node.border.color, 'border');
    assert.equal('selection' in node, false);
    assert.equal('tabId' in node, false);
  }
  for (const cell of cells(layout)) {
    assert.deepEqual(cell.border, { width: 2, color: 'border' });
    assert.deepEqual(cell.focus.border, { width: 2, color: '#a68b55' });
    assert.equal(cell.type, 'column');
    assert.ok(cell.id.startsWith('fv-cell-'));
    assert.deepEqual(cell.children[1].size, { px: 22 });
    assert.equal(cell.children[1].content.mod, MOD);
    assert.equal(cell.children[1].content.props.cell, cell.id);
    assert.deepEqual(cell.children[0].content, selection(cell) ? { terminal: selection(cell).terminal } : { mod: MOD, props: { role: 'empty', cell: cell.id } });
  }
}

test('shipped layout normalizes to the native model and keeps toolbar/header dividers fixed', () => {
  const shipped = JSON.parse(readFileSync(new URL('../native/layouts/focus-view.json', import.meta.url), 'utf8'));
  safety(shipped);
  const layout = normalizeLayout(shipped);
  safety(layout);
  assert.equal(layout.resizable, false);
  assert.ok(cells(layout).every(cell => cell.resizable === false));
});

test('legacy borders normalize to muted gold focus borders without changing saved cell data', () => {
  for (const focus of [undefined, { border: { width: 2, color: 'accent' }, background: 'custom' }]) {
    const source = createLayout(1, 1, [chosen(1)]);
    const cell = cells(source)[0];
    cell.border = { width: 2, color: 'border' };
    if (focus) cell.focus = focus;
    else delete cell.focus;
    cell.size = { weight: 3 };
    const expected = structuredClone(source);
    cells(expected)[0].border = { width: 2, color: 'border' };
    cells(expected)[0].focus = { ...focus, border: { width: 2, color: '#a68b55' } };
    const normalized = normalizeLayout(freeze(source));
    safety(normalized);
    assert.deepEqual(normalized, expected);
    assert.deepEqual(normalizeLayout(normalized), normalized);
  }
});

test('native terminal-body removal is recovered without losing the cell, siblings, or saved sizes', () => {
  const source = createLayout(2, 1, [chosen(1), chosen(2)]);
  const cell = cells(source)[0];
  cell.size = { weight: 3 }; cell.min = 90;
  source.children[1].children[0].size = { px: 350 };
  const headerId = cell.children[1].id;
  // Exactly what native remove_slot(bodyId) does: keep the authored container.
  cell.children.splice(0, 1);
  const before = JSON.stringify(source);
  assert.throws(() => assertFocus(source), /malformed cell/);
  const recovered = normalizeLayout(freeze(source));
  const fixed = findCell(recovered, cell.id);
  assert.equal(fixed.children[1].id, headerId);
  assert.equal(fixed.children[0].id, `${cell.id}-body`);
  assert.equal(selection(fixed), null);
  assert.deepEqual(fixed.size, { weight: 3 });
  assert.equal(fixed.min, 90);
  assert.deepEqual(recovered.children[1].children[0].size, { px: 350 });
  assert.deepEqual(addresses(recovered), [chosen(2).terminal]);
  assert.equal(JSON.stringify(source), before);
  assert.deepEqual(normalizeLayout(recovered), recovered);
  for (const operation of [
    tree => assignCell(tree, cell.id, chosen(3)), tree => assignCell(tree, cell.id, null),
    tree => removeCell(tree, cell.id), tree => splitCell(tree, cell.id, 'right'),
    tree => reshape(tree, 2, 2), addCell,
  ]) assert.doesNotThrow(() => safety(operation(source)));
});

test('legacy saved layouts move headers below bodies while keeping assignments and divider sizes', () => {
  const old = createLayout(2, 2, [chosen(1), chosen(2)]);
  old.resizable = true;
  for (const cell of cells(old)) {
    cell.resizable = true;
    cell.children.reverse();
  }
  cells(old)[0].children[0].size = { px: 58 };
  cells(old)[0].size = { weight: 7 };
  old.children[1].children[0].size = { px: 290 };
  const before = JSON.stringify(old);
  const upgraded = normalizeLayout(freeze(old));
  safety(upgraded);
  assert.deepEqual(addresses(upgraded), addresses(old));
  assert.deepEqual(cells(upgraded).map(cell => cell.id), cells(old).map(cell => cell.id));
  assert.deepEqual(cells(upgraded)[0].size, { weight: 7 });
  assert.deepEqual(upgraded.children[1].children[0].size, { px: 290 });
  assert.equal(JSON.stringify(old), before);
  assert.deepEqual(normalizeLayout(upgraded), upgraded);
  assert.doesNotThrow(() => addCell(old));
});

test('selection supports both header positions and header-only cells without mutation', () => {
  const cell = newCell(chosen(1));
  assert.deepEqual(selection(freeze(cell)), chosen(1));
  const legacy = { ...cell, children: [...cell.children].reverse() };
  assert.deepEqual(selection(freeze(legacy)), chosen(1));
  assert.deepEqual(selection({ ...cell, children: [cell.children[1]] }), chosen(1));
  assert.equal(selection({ ...cell, children: [cell.children[0]] }), null);
  assert.equal(selection(null), null);
});

test('fixed-header legacy order migrates and named header-only cells repair idempotently', () => {
  for (const legacy of [false, true]) {
    let source = createLayout(1, 1, [chosen(1)]);
    const id = cells(source)[0].id;
    source = renameCell(source, id, 'Persistent name');
    const cell = findCell(source, id);
    if (legacy) cell.children.reverse();
    const migrated = normalizeLayout(freeze(source));
    safety(migrated);
    assert.deepEqual(selection(findCell(migrated, id)), chosen(1));
    const damaged = JSON.parse(JSON.stringify(source));
    findCell(damaged, id).children = findCell(damaged, id).children.filter(child => child.content.mod === MOD);
    const repaired = normalizeLayout(freeze(damaged));
    safety(repaired);
    assert.equal(selection(findCell(repaired, id)), null);
    assert.equal(findCell(repaired, id).children[1].content.props.name, 'Persistent name');
    assert.deepEqual(normalizeLayout(repaired), repaired);
  }
});

test('cell names are trimmed, focus-only, immutable and reset by empty input', () => {
  const source = freeze(createLayout(1, 1, [chosen(1)]));
  const id = cells(source)[0].id;
  const named = renameCell(source, id, '  My console \n ');
  const props = findCell(named, id).children[1].content.props;
  assert.equal(props.name, 'My console');
  assert.equal(findCell(source, id).children[1].content.props.name, undefined);
  assert.deepEqual(selection(findCell(named, id)), chosen(1));
  assert.deepEqual(findCell(named, id).children[0].content, { terminal: chosen(1).terminal });
  for (const blank of ['', ' \n\t ']) {
    const reset = renameCell(freeze(named), id, blank);
    assert.equal(Object.hasOwn(findCell(reset, id).children[1].content.props, 'name'), false);
    safety(reset);
  }
  assert.throws(() => renameCell(source, id, null), /string/);
});

test('cell names survive assignments, clearing, splits, reshape, add and last-cell removal', () => {
  let layout = createLayout(1, 1, [chosen(1)]);
  const id = cells(layout)[0].id;
  layout = freeze(renameCell(layout, id, 'Custom'));
  for (const operation of [
    tree => assignCell(tree, id, chosen(2)), tree => assignCell(tree, id, null),
    tree => splitCell(tree, id, 'right'), tree => reshape(tree, 2, 2),
    tree => removeCell(tree, id), addCell,
  ]) {
    const result = operation(layout);
    assert.equal(findCell(result, id).children[1].content.props.name, 'Custom');
    for (const cell of cells(result).filter(cell => cell.id !== id)) {
      assert.equal(cell.children[1].content.props.name, undefined);
    }
    safety(result);
  }
});

test('recovery does not paper over unrelated layout corruption', () => {
  const damaged = createLayout(1, 1, [chosen(1)]);
  const cell = cells(damaged)[0];
  cell.children.splice(0, 1);
  cell.children[0].content.mod = 'another-mod';
  assert.throws(() => normalizeLayout(damaged));
  assert.throws(() => normalizeLayout({ id: 'another-layout' }), /Invalid focus layout/);
});

test('all sixteen native grid dimensions have row-major selections and safe schema', () => {
  for (let columns = 1; columns <= 4; columns++) for (let rows = 1; rows <= 4; rows++) {
    const selections = Array.from({ length: columns * rows }, (_, i) => chosen(i));
    const layout = createLayout(columns, rows, freeze(selections));
    safety(layout);
    assert.equal(cells(layout).length, columns * rows);
    assert.deepEqual(addresses(layout), selections.map(s => s.terminal));
    assert.equal(layout.children[1].children.length, rows);
    assert.ok(layout.children[1].children.every(row => row.children.length === columns));
  }
});

test('cells, assignment and selection are isolated from the input', () => {
  assert.equal(selection(newCell()), null);
  const source = freeze(createLayout());
  const id = cells(source)[0].id;
  const input = freeze({ ...chosen(1), title: 'not persisted' });
  const assigned = assignCell(source, id, input);
  assert.equal(selection(findCell(source, id)), null);
  assert.deepEqual(selection(findCell(assigned, id)), chosen(1));
  assert.notEqual(selection(findCell(assigned, id)), input);
  assert.deepEqual(cells(assignCell(freeze(assigned), id, null)).map(selection), [null, null, null, null]);
  safety(assigned);
});

test('duplicate terminal guard covers create, assign and malformed layouts', () => {
  assert.throws(() => createLayout(2, 1, [chosen(1), chosen(1)]), /duplicate terminal/i);
  const layout = freeze(createLayout(2, 1, [chosen(1)]));
  assert.throws(() => assignCell(layout, cells(layout)[1].id, chosen(1)), /duplicate terminal/i);
  assert.doesNotThrow(() => assignCell(layout, cells(layout)[0].id, chosen(1)));
});

test('splits preserve stable IDs, reading order, source and dragged sizing', () => {
  for (const direction of ['left', 'right', 'up', 'down']) {
    const source = createLayout(2, 1, [chosen(1), chosen(2)]);
    const first = cells(source)[0];
    first.size = { weight: 3 }; first.min = 70; first.max = 900;
    const before = JSON.stringify(source);
    const result = splitCell(freeze(source), first.id, direction);
    assert.equal(JSON.stringify(source), before);
    const beforeCell = direction === 'left' || direction === 'up';
    assert.deepEqual(cells(result).map(c => selection(c)?.terminal || null),
      beforeCell ? [null, chosen(1).terminal, chosen(2).terminal] : [chosen(1).terminal, null, chosen(2).terminal]);
    assert.deepEqual(findCell(result, first.id).size, { weight: 1 });
    assert.equal(findCell(result, first.id).min, undefined);
    assert.equal(findCell(result, first.id).max, undefined);
    const wrapper = nodes(result).find(n => n.children?.some(child => child.id === first.id));
    assert.equal(wrapper.type, direction === 'left' || direction === 'right' ? 'row' : 'column');
    assert.deepEqual(wrapper.size, { weight: 3 });
    assert.equal(wrapper.min, 70);
    safety(result);
  }
});

test('remove collapses nested splits without losing parent slot sizing; last becomes empty', () => {
  let layout = createLayout(1, 1, [chosen(1)]);
  const id = cells(layout)[0].id;
  layout = splitCell(layout, id, 'right');
  const wrapper = layout.children[1].children[0].children[0];
  wrapper.size = { px: 640 }; wrapper.min = 120;
  const blank = cells(layout)[1].id;
  const removed = removeCell(freeze(layout), blank);
  assert.deepEqual(findCell(removed, id).size, { px: 640 });
  assert.equal(findCell(removed, id).min, 120);
  assert.deepEqual(addresses(removed), [chosen(1).terminal]);
  const empty = removeCell(freeze(removed), id);
  assert.equal(cells(empty).length, 1);
  assert.equal(cells(empty)[0].id, id);
  assert.equal(selection(cells(empty)[0]), null);
  safety(empty);
});

test('collapsing a subdivision clears child size constraints when its parent had none', () => {
  let layout = createLayout(2, 1);
  const first = cells(layout)[0].id;
  layout = splitCell(layout, first, 'down');
  const old = findCell(layout, first);
  old.size = { px: 360 }; old.min = 200; old.max = 450;
  const remove = cells(layout)[1].id;
  const result = removeCell(layout, remove);
  assert.equal(findCell(result, first).size, undefined);
  assert.equal(findCell(result, first).min, undefined);
  assert.equal(findCell(result, first).max, undefined);
});

test('removing each cell retains every other selection in reading order', () => {
  const layout = freeze(createLayout(4, 4, Array.from({ length: 16 }, (_, i) => chosen(i))));
  for (const cell of cells(layout)) {
    const result = removeCell(layout, cell.id);
    assert.deepEqual(addresses(result), addresses(layout).filter(address => address !== selection(cell).terminal));
    safety(result);
  }
});

test('reshape compacts assigned cells in reading order, preserves IDs, resets sizes and never loses terminals', () => {
  let layout = createLayout(4, 2);
  const ids = cells(layout).map(c => c.id);
  layout = assignCell(layout, ids[1], chosen(1));
  layout = assignCell(layout, ids[6], chosen(2));
  findCell(layout, ids[6]).size = { weight: 7 };
  const before = JSON.stringify(layout);
  freeze(layout);
  assert.throws(() => reshape(layout, 1, 1), /lose terminals/);
  for (let columns = 1; columns <= 4; columns++) for (let rows = 1; rows <= 4; rows++) {
    if (columns * rows < 2) continue;
    const result = reshape(layout, columns, rows);
    assert.deepEqual(addresses(result), [chosen(1).terminal, chosen(2).terminal]);
    assert.deepEqual(cells(result).slice(0, 2).map(c => c.id), [ids[1], ids[6]]);
    assert.deepEqual(findCell(result, ids[6]).size, { weight: 1 });
    safety(result);
  }
  assert.equal(JSON.stringify(layout), before);
});

test('add appends blank column while preserving existing splits and board ID', () => {
  const layout = createLayout(2, 2, [chosen(1), chosen(2)]);
  layout.children[1].size = { weight: 4 };
  layout.children[1].children[0].size = { px: 240 };
  const result = addCell(freeze(layout));
  assert.deepEqual(cells(result).slice(0, 4), cells(layout));
  assert.equal(selection(cells(result)[4]), null);
  assert.equal(result.children[1].type, 'row');
  assert.deepEqual(result.children[1].size, { weight: 4 });
  assert.deepEqual(result.children[1].children[0].children, layout.children[1].children);
  assert.deepEqual(result.children[1].children[0].size, { weight: 4 });
  assert.equal(result.children[1].children[0].min, undefined);
  safety(result);
});

test('validation, missing IDs and max capacity fail without mutating input', () => {
  for (const args of [[0, 1], [1, 5], [1.5, 1], ['2', 2], [NaN, 1]]) assert.throws(() => createLayout(...args), /integers/);
  const full = freeze(createLayout(4, 4));
  assert.equal(cells(full).length, MAX_CELLS);
  assert.throws(() => addCell(full), /at most 16/);
  assert.throws(() => splitCell(full, cells(full)[0].id, 'right'), /at most 16/);
  for (const op of [removeCell, assignCell, splitCell, renameCell]) assert.throws(() => op(full, 'missing', null), /not found/);
  assert.throws(() => splitCell(createLayout(), cells(full)[0].id, 'diagonal'), /not found/);
  const malformed = createLayout();
  malformed.id = 'other';
  assert.throws(() => assertFocus(malformed), /root/);
  assert.throws(() => addCell(malformed), /root/);
  const duplicate = createLayout();
  duplicate.children[1].id = duplicate.children[0].id;
  assert.throws(() => assertFocus(duplicate));
  const bad = createLayout();
  bad.children[1].resizable = false;
  assert.throws(() => assertFocus(bad), /resizable/);
});

test('catalog includes all tabs across spaces, unsupported mods and unavailable terminals without changing source tabs', () => {
  const spaces = freeze([
    { id: 's1', name: 'Local repo', machine: null, tabs: [{ id: 'a', name: 'Build' }, { id: 'b', name: 'Mods' }, { id: 'c', name: 'Empty' }] },
    { id: 's2', name: 'Remote repo', machine: 'server', tabs: [{ id: 'd', name: 'Deploy' }] },
  ]);
  const panes = freeze([
    { tab: 'a', terminal: 't1', title: 'Compiler', cwd: '/src/widget' },
    { tab: 'b', terminal: null, mod: 'notes', title: 'Notes' },
    { tab: 'd', terminal: 'server/t2', title: 'Release', cwd: '/srv/app' },
    { tab: 'd', terminal: 'server/t3', title: 'Stopped', cwd: '/srv/old' },
    { tab: 'other', terminal: 'elsewhere', title: 'Unrelated' },
  ]);
  const terminals = freeze([{ address: 't1', state: 'live' }, { address: 'server/t3', state: 'exited' }]);
  const before = JSON.stringify({ spaces, panes, terminals });
  const result = catalog(spaces, panes, terminals);
  assert.equal(result.length, 4);
  assert.equal(result[1].unsupportedCount, 1);
  assert.deepEqual(result[1].choices, []);
  assert.deepEqual(result[2].choices, []);
  assert.equal(result[0].choices[0].unavailable, undefined);
  assert.ok(result[3].choices.every(choice => choice.unavailable));
  assert.equal(result[3].choices[0].machine, 'server');
  for (const query of [' SERVER ', 'Remote repo', 'deploy', '/srv/app', 'Release', 'Compiler', 'widget', 'Build']) assert.ok(catalog(spaces, panes, terminals, query).length > 0);
  assert.equal(catalog(spaces, panes, terminals, 'notes-does-not-exist').length, 0);
  assert.equal(catalog(spaces, panes, terminals, 'Mods')[0].unsupportedCount, 1);
  assert.equal(JSON.stringify({ spaces, panes, terminals }), before);
});


test('directional navigation follows grids, weights and nested splits without mutation', async () => {
  const { directionalTerminal: go } = await import('../native/mods/focus-view/model.js');
  const tree = freeze(createLayout(2, 2, [1, 2, 3, 4].map(chosen)));
  const live = new Set(addresses(tree));
  for (const [from, direction, to] of [[1, 'right', 2], [2, 'left', 1], [1, 'down', 3], [3, 'up', 1], [4, 'up', 2]]) {
    assert.equal(go(tree, chosen(from).terminal, direction, live), chosen(to).terminal);
  }
  for (const direction of ['left', 'up', 'invalid']) assert.equal(go(tree, chosen(1).terminal, direction, live), null);
  assert.equal(go(tree, 'unassigned', 'right', live), null);
  assert.equal(go(tree, chosen(1).terminal, 'right', new Set()), null);
  let split = createLayout(2, 1, [chosen(1), chosen(2)]);
  split = splitCell(split, cells(split)[0].id, 'down');
  split = assignCell(split, cells(split)[1].id, chosen(3));
  assert.equal(go(split, chosen(1).terminal, 'down', live), chosen(3).terminal);
  assert.equal(go(split, chosen(3).terminal, 'right', live), chosen(2).terminal);
  assert.equal(go(split, chosen(1).terminal, 'right', new Set([chosen(3).terminal])), null);
});

test('cell navigation includes empty cells, respects hidden/offline cells, and preserves split geometry', async () => {
  const { directionalCell: go } = await import('../native/mods/focus-view/model.js');
  const tree = freeze(createLayout(3, 1, [chosen(1), null, chosen(2)]));
  const [a, empty, b] = cells(tree);
  const live = new Set(addresses(tree));
  assert.equal(go(tree, a.id, 'right', live), empty.id);
  assert.equal(go(tree, empty.id, 'right', live), b.id);
  assert.equal(go(tree, empty.id, 'left', live), a.id);
  assert.equal(go(tree, empty.id, 'right', new Set()), null);
  assert.equal(go(tree, a.id, 'left', live), null);
  assert.equal(go(tree, 'missing', 'right', live), null);
  assert.equal(go(tree, a.id, 'invalid', live), null);
  const hidden = structuredClone(tree);
  cells(hidden)[1].hidden = true;
  assert.equal(go(hidden, a.id, 'right', live), b.id);
  const source = createLayout(2, 1, [chosen(1), chosen(2)]);
  source.children[1].children[0].children[0].size = { weight: 3 };
  const split = freeze(splitCell(source, cells(source)[0].id, 'down'));
  const [top, bottom, right] = cells(split);
  assert.equal(go(split, top.id, 'down', live), bottom.id);
  assert.equal(go(split, bottom.id, 'right', live), right.id);
});

test('legacy cells expose implicit tabs without changing saved metadata', () => {
  const layout = freeze(createLayout(1, 1, [chosen(1)]));
  const id = cells(layout)[0].id;
  assert.deepEqual(panelTabs(cells(layout)[0]), [chosen(1)]);
  assert.equal(activeTab(cells(layout)[0]), 0);
  for (const result of [normalizeLayout(layout), switchTab(layout, id, -1), assignCell(layout, id, chosen(2)), removeTab(layout, id)]) {
    safety(result);
    const props = cells(result)[0].children[1].content.props;
    assert.equal('tabs' in props, false);
    assert.equal('activeTab' in props, false);
  }
});

test('tab operations clone inputs, mount only active terminals, wrap and preserve inactive assignments', () => {
  let layout = freeze(createLayout(1, 1, [chosen(1)]));
  const id = cells(layout)[0].id;
  const input = chosen(2);
  layout = addTab(layout, id, input);
  input.tabName = 'changed';
  assert.deepEqual(panelTabs(cells(layout)[0]), [chosen(1), chosen(2)]);
  assert.equal(activeTab(cells(layout)[0]), 1);
  assert.deepEqual(nodes(layout).filter(n => n.content?.terminal).map(n => n.content.terminal), [chosen(2).terminal]);
  layout = addTab(freeze(layout), id);
  assert.deepEqual(panelTabs(cells(layout)[0]), [chosen(1), chosen(2), null]);
  assert.equal(selection(cells(layout)[0]), null);
  layout = switchTab(freeze(layout), id, 1);
  assert.equal(activeTab(cells(layout)[0]), 0);
  layout = switchTab(freeze(layout), id, -4);
  assert.equal(activeTab(cells(layout)[0]), 2);
  layout = assignCell(freeze(layout), id, chosen(3));
  assert.deepEqual(panelTabs(cells(layout)[0]), [chosen(1), chosen(2), chosen(3)]);
  layout = removeTab(freeze(layout), id);
  assert.equal(activeTab(cells(layout)[0]), 1);
  assert.deepEqual(selection(cells(layout)[0]), chosen(2));
  layout = switchTab(layout, id, -1);
  layout = removeTab(layout, id);
  assert.deepEqual(panelTabs(cells(layout)[0]), [chosen(2)]);
  layout = removeTab(layout, id);
  assert.deepEqual(panelTabs(cells(layout)[0]), [null]);
  assert.equal(activeTab(cells(layout)[0]), 0);
  safety(layout);
});

test('closing a middle tab selects its predecessor, not its successor', () => {
  let layout = createLayout(1, 1, [chosen(1)]);
  const id = cells(layout)[0].id;
  layout = addTab(layout, id, chosen(2));
  layout = addTab(layout, id, chosen(3));
  layout = switchTab(layout, id, -1);
  const closed = removeTab(freeze(layout), id);
  assert.deepEqual(panelTabs(cells(closed)[0]), [chosen(1), chosen(3)]);
  assert.equal(activeTab(cells(closed)[0]), 0);
  assert.deepEqual(selection(cells(closed)[0]), chosen(1));
});

test('tabs reject duplicate terminals, malformed selections, indices and active selection mismatches', () => {
  const source = createLayout(2, 1, [chosen(1), chosen(2)]);
  const id = cells(source)[0].id;
  assert.throws(() => addTab(source, id, chosen(1)), /duplicate terminal/);
  assert.throws(() => addTab(source, id, chosen(2)), /duplicate terminal/);
  const layout = addTab(source, id, chosen(3));
  assert.throws(() => assignCell(layout, id, chosen(1)), /duplicate terminal/);
  assert.throws(() => assignCell(layout, cells(layout)[1].id, chosen(1)), /duplicate terminal/);
  for (const mutate of [
    p => { p.activeTab = -1; }, p => { p.activeTab = 2; }, p => { p.activeTab = 0.5; },
    p => { delete p.activeTab; }, p => { delete p.tabs; }, p => { p.tabs = []; },
    p => { p.tabs = null; }, p => { p.tabs[0] = {}; }, p => { p.tabs[0] = undefined; },
    p => { p.tabs[0] = chosen(2); }, p => { p.tabs[0] = chosen(3); },
    p => { p.selection = chosen(4); },
  ]) {
    const invalid = structuredClone(layout);
    mutate(cells(invalid)[0].children[1].content.props);
    assert.throws(() => assertFocus(invalid));
    assert.throws(() => normalizeLayout(invalid));
  }
  for (const delta of [NaN, Infinity, 0.1, '1']) assert.throws(() => switchTab(layout, id, delta), /integer/);
  for (const operation of [addTab, switchTab, removeTab]) assert.throws(() => operation(layout, 'missing', 1), /not found/);
});

test('body removal selects the previous tab and reshape retains its assignment', () => {
  let layout = createLayout(2, 1);
  const id = cells(layout)[1].id;
  layout = assignCell(layout, id, chosen(1));
  layout = addTab(layout, id, chosen(2));
  findCell(layout, id).children.shift();
  const repaired = normalizeLayout(freeze(layout));
  assert.deepEqual(panelTabs(findCell(repaired, id)), [chosen(1)]);
  assert.equal(activeTab(findCell(repaired, id)), 0);
  assert.deepEqual(selection(findCell(repaired, id)), chosen(1));
  assert.deepEqual(normalizeLayout(repaired), repaired);
  const compact = reshape(freeze(repaired), 1, 1);
  assert.equal(cells(compact)[0].id, id);
  assert.deepEqual(panelTabs(cells(compact)[0]), [chosen(1)]);
  assert.deepEqual(selection(cells(switchTab(compact, id, -1))[0]), chosen(1));
  const full = assignCell(repaired, cells(repaired)[0].id, chosen(3));
  assert.throws(() => reshape(full, 1, 1), /lose terminals/);
  safety(compact);
});

test('whole-cell moves preserve IDs, tabs and names while slot constraints stay put', async () => {
  const { moveCell } = await import('../native/mods/focus-view/model.js');
  let layout = createLayout(2, 2, [chosen(1), chosen(2), chosen(3)]);
  const id = cells(layout)[0].id;
  layout = renameCell(addTab(layout, id, chosen(4)), id, 'Agent');
  cells(layout).forEach((cell, index) => {
    cell.size = { weight: index + 1 };
    cell.min = index + 10;
    cell.max = index + 100;
  });
  const original = structuredClone(layout);
  const initial = layout;
  const payload = cell => { const copy = structuredClone(cell); delete copy.size; delete copy.min; delete copy.max; return copy; };
  const expected = payload(findCell(layout, id));
  assert.deepEqual(moveCell(freeze(layout), id, 'left'), layout);
  const grid = freeze(createLayout(2, 2));
  for (const [index, direction] of [[0, 'up'], [1, 'right'], [2, 'left'], [3, 'down']]) {
    assert.deepEqual(moveCell(grid, cells(grid)[index].id, direction), grid);
  }
  for (const [direction, index] of [['right', 1], ['down', 3], ['left', 2], ['up', 0]]) {
    layout = moveCell(freeze(layout), id, direction);
    assert.equal(cells(layout)[index].id, id);
    assert.deepEqual(payload(findCell(layout, id)), expected);
    cells(layout).forEach((cell, slot) => {
      assert.deepEqual(cell.size, { weight: slot + 1 });
      assert.equal(cell.min, slot + 10);
      assert.equal(cell.max, slot + 100);
    });
    assertFocus(layout);
  }
  assert.deepEqual(initial, original);
});

test('overview swaps arbitrary nested cells while retaining slot sizing and folded payloads', () => {
  let layout = createLayout(2, 2, [1, 2, 3, 4].map(chosen));
  const [sourceId, , , targetId] = cells(layout).map(cell => cell.id);
  layout = splitCell(layout, targetId, 'down');
  layout = renameCell(addTab(layout, sourceId, chosen(5)), sourceId, 'Source');
  Object.assign(findCell(layout, sourceId), { size: { px: 360 }, min: 100, max: 500 });
  Object.assign(findCell(layout, targetId), { size: { weight: 7 }, min: 20 });
  layout = toggleFoldCell(layout, sourceId);
  const original = structuredClone(layout);
  const sourceIndex = cells(layout).findIndex(cell => cell.id === sourceId);
  const targetIndex = cells(layout).findIndex(cell => cell.id === targetId);
  const result = swapCells(freeze(layout), sourceId, targetId);
  assert.equal(cells(result)[sourceIndex].id, targetId);
  assert.equal(cells(result)[targetIndex].id, sourceId);
  assert.deepEqual(panelTabs(findCell(result, sourceId)), [chosen(1), chosen(5)]);
  assert.equal(findCell(result, sourceId).children[1].content.props.name, 'Source');
  assert.equal(isFolded(findCell(result, sourceId)), true);
  assert.equal(foldAxis(findCell(result, sourceId)), 'column');
  const unfolded = toggleFoldCell(result, sourceId);
  assert.deepEqual(findCell(unfolded, sourceId).size, { weight: 7 });
  assert.equal(findCell(unfolded, sourceId).min, 20);
  assert.equal(findCell(unfolded, sourceId).max, undefined);
  assert.deepEqual(findCell(result, targetId).size, { px: 360 });
  assert.equal(findCell(result, targetId).min, 100);
  assert.equal(findCell(result, targetId).max, 500);
  assert.deepEqual(swapCells(result, sourceId, targetId), original);
  assert.deepEqual(layout, original);
  assertFocus(result);
});

test('overview relocation preserves nested cell payloads and target slot in every direction', () => {
  for (const direction of ['left', 'right', 'up', 'down']) {
    let layout = createLayout(2, 2, [1, 2, 3, 4].map(chosen));
    const [sourceId, siblingId, , targetId] = cells(layout).map(cell => cell.id);
    layout = renameCell(addTab(layout, sourceId, chosen(5)), sourceId, 'Moved');
    layout = addTab(layout, targetId, chosen(6));
    const oldParent = layout.children[1].children[0];
    Object.assign(oldParent, { size: { px: 400 }, min: 50 });
    Object.assign(findCell(layout, targetId), { size: { weight: 3 }, min: 80, max: 900 });
    const ids = cells(layout).map(cell => cell.id).sort();
    const payloads = new Map(cells(layout).map(cell => [cell.id, structuredClone(cell.children)]));
    const before = JSON.stringify(layout);
    const result = relocateCell(freeze(layout), sourceId, targetId, direction);
    assert.deepEqual(cells(result).map(cell => cell.id).sort(), ids);
    assert.equal(nodes(result).some(node => node.id === oldParent.id), false);
    assert.deepEqual(findCell(result, siblingId).size, { px: 400 });
    assert.equal(findCell(result, siblingId).min, 50);
    const wrapper = nodes(result).find(node => node.children?.some(child => child.id === targetId));
    assert.equal(wrapper.type, ['left', 'right'].includes(direction) ? 'row' : 'column');
    assert.deepEqual(wrapper.children.map(cell => cell.id), ['left', 'up'].includes(direction) ? [sourceId, targetId] : [targetId, sourceId]);
    assert.deepEqual(wrapper.size, { weight: 3 });
    assert.equal(wrapper.min, 80);
    assert.equal(wrapper.max, 900);
    for (const id of [sourceId, targetId]) {
      assert.deepEqual(findCell(result, id).size, { weight: 1 });
      assert.equal(findCell(result, id).min, undefined);
      assert.equal(findCell(result, id).max, undefined);
    }
    for (const cell of cells(result)) assert.deepEqual(cell.children, payloads.get(cell.id));
    assert.equal(JSON.stringify(layout), before);
    safety(result);
  }
});

test('overview relocation collapses an emptied branch and a shared source parent without losing the target', () => {
  for (const columns of [1, 2]) {
    const layout = createLayout(columns, 2, [chosen(1), chosen(2)]);
    const [source, target] = cells(layout);
    const sourceParentId = layout.children[1].children[0].id;
    const result = relocateCell(freeze(layout), source.id, target.id, 'up');
    assert.equal(cells(result).length, columns * 2);
    assert.deepEqual(cells(result).map(cell => cell.id).sort(), cells(layout).map(cell => cell.id).sort());
    assert.equal(nodes(result).some(node => node.id === sourceParentId), false);
    assert.deepEqual(addresses(result).sort(), addresses(layout).sort());
    safety(result);
  }
});

test('overview relocation retains folds and saved body visibility across axes and at capacity', () => {
  let layout = createLayout(4, 4, Array.from({ length: 16 }, (_, i) => chosen(i)));
  const [sourceId, targetId] = cells(layout).map(cell => cell.id);
  findCell(layout, sourceId).children[0].hidden = false;
  layout = toggleFoldCell(toggleFoldCell(layout, sourceId), targetId);
  const result = relocateCell(freeze(layout), sourceId, targetId, 'down');
  assert.equal(cells(result).length, MAX_CELLS);
  for (const id of [sourceId, targetId]) {
    const cell = findCell(result, id);
    assert.equal(isFolded(cell), true);
    assert.equal(foldAxis(cell), 'column');
    assert.deepEqual(cell.size, { px: 26 });
    assert.equal(cell.children[0].hidden, true);
    const unfolded = findCell(toggleFoldCell(result, id), id);
    assert.deepEqual(unfolded.size, { weight: 1 });
    assert.equal(unfolded.min, undefined);
    assert.equal(unfolded.max, undefined);
  }
  assert.equal(findCell(toggleFoldCell(result, sourceId), sourceId).children[0].hidden, false);
  assert.deepEqual(usedTerminals(result), usedTerminals(layout));
  assertFocus(result);
});

test('overview merge appends every source tab, selects its active tab and collapses its parent atomically', () => {
  let layout = createLayout(2, 1, [chosen(1), chosen(2)]);
  const [sourceId, targetId] = cells(layout).map(cell => cell.id);
  layout = splitCell(layout, sourceId, 'down');
  layout = addTab(addTab(addTab(layout, sourceId, chosen(3)), sourceId), sourceId, chosen(4));
  layout = switchTab(layout, sourceId, -2);
  layout = renameCell(addTab(layout, targetId, chosen(5)), targetId, 'Target');
  layout = toggleFoldCell(layout, targetId);
  const sourceParent = nodes(layout).find(node => node.children?.some(child => child.id === sourceId));
  Object.assign(sourceParent, { size: { px: 300 }, min: 75 });
  const siblingId = sourceParent.children[1].id;
  const snapshot = structuredClone(layout);
  const result = mergeCells(freeze(layout), sourceId, targetId);
  assert.equal(findCell(result, sourceId), undefined);
  assert.equal(cells(result).length, 2);
  assert.equal(nodes(result).some(node => node.id === sourceParent.id), false);
  assert.deepEqual(findCell(result, siblingId).size, { px: 300 });
  assert.equal(findCell(result, siblingId).min, 75);
  const target = findCell(result, targetId);
  assert.deepEqual(panelTabs(target), [chosen(2), chosen(5), chosen(1), chosen(3), null, chosen(4)]);
  assert.equal(activeTab(target), 3);
  assert.deepEqual(selection(target), chosen(3));
  assert.deepEqual(target.children[0].content, { terminal: chosen(3).terminal });
  assert.equal(target.children[1].content.props.name, 'Target');
  assert.equal(isFolded(target), true);
  assert.deepEqual(usedTerminals(result), usedTerminals(layout));
  assert.deepEqual(layout, snapshot);
  assertFocus(result);
});

test('overview merge of the final pair preserves empty tabs and folded survivor slot sizing', () => {
  let layout = createLayout(1, 1, [chosen(1)]);
  const targetId = cells(layout)[0].id;
  layout = splitCell(layout, targetId, 'right');
  const sourceId = cells(layout)[1].id;
  layout = addTab(layout, sourceId, chosen(2));
  layout = addTab(layout, sourceId);
  const wrapper = nodes(layout).find(node => node.children?.some(child => child.id === sourceId));
  Object.assign(wrapper, { size: { px: 640 }, min: 120, max: 800 });
  layout = toggleFoldCell(toggleFoldCell(layout, sourceId), targetId);
  const result = mergeCells(freeze(layout), sourceId, targetId);
  assert.equal(cells(result).length, 1);
  assert.deepEqual(panelTabs(cells(result)[0]), [chosen(1), null, chosen(2), null]);
  assert.equal(activeTab(cells(result)[0]), 3);
  assert.equal(selection(cells(result)[0]), null);
  const unfolded = toggleFoldCell(result, targetId);
  assert.deepEqual(cells(unfolded)[0].size, { px: 640 });
  assert.equal(cells(unfolded)[0].min, 120);
  assert.equal(cells(unfolded)[0].max, 800);
  assert.deepEqual(usedTerminals(result), usedTerminals(layout));
  assertFocus(result);
});

test('overview edits reject invalid inputs and safely no-op on self, including the last cell', () => {
  for (const count of [1, 2]) {
    const layout = freeze(createLayout(count, 1, [chosen(1)]));
    const id = cells(layout)[0].id;
    for (const operation of [swapCells, mergeCells, (tree, source, target) => relocateCell(tree, source, target, 'left')]) {
      assert.deepEqual(operation(layout, id, id), layout);
      for (const missing of ['missing', undefined, null]) {
        assert.throws(() => operation(layout, id, missing), /not found/);
        assert.throws(() => operation(layout, missing, id), /not found/);
      }
      const malformed = structuredClone(layout);
      malformed.id = 'other';
      assert.throws(() => operation(malformed, id, id), /Invalid focus layout/);
    }
    for (const direction of ['diagonal', 'x', 'toString', undefined, null]) {
      assert.throws(() => relocateCell(layout, id, id, direction), /direction/);
    }
    const duplicate = structuredClone(layout);
    const props = cells(duplicate)[0].children[1].content.props;
    props.tabs = [chosen(1), chosen(1)]; props.activeTab = 0;
    for (const operation of [swapCells, mergeCells]) assert.throws(() => operation(duplicate, id, id), /duplicate terminal/);
  }
});

test('existing-group insertion prunes unrelated source splits and retains destination slots and payloads', () => {
  let layout = createLayout(2, 2, [1, 2, 3, 4].map(chosen));
  const [sourceId, survivorId] = cells(layout).map(cell => cell.id);
  layout = renameCell(addTab(layout, sourceId, chosen(5)), sourceId, 'Moved');
  const [vacated, destination] = layout.children[1].children;
  Object.assign(vacated, { size: { px: 350 }, min: 70, max: 500 });
  Object.assign(findCell(layout, sourceId), { size: { px: 90 }, min: 30, max: 120 });
  destination.children.forEach((cell, i) => Object.assign(cell, { size: { weight: i + 2 }, min: i + 10 }));
  const payload = structuredClone(findCell(layout, sourceId).children);
  const snapshot = structuredClone(layout);
  const result = moveCellToGroup(freeze(layout), sourceId, destination.id, 1);
  const target = nodes(result).find(node => node.id === destination.id);
  assert.deepEqual(target.children.map(node => node.id), [destination.children[0].id, sourceId, destination.children[1].id]);
  assert.deepEqual(target.children[0], destination.children[0]);
  assert.deepEqual(target.children[2], destination.children[1]);
  assert.equal(nodes(result).some(node => node.id === vacated.id), false);
  assert.deepEqual(findCell(result, survivorId).size, { px: 350 });
  assert.equal(findCell(result, survivorId).min, 70);
  assert.equal(findCell(result, survivorId).max, 500);
  assert.deepEqual(findCell(result, sourceId).size, { weight: 1 });
  assert.equal(findCell(result, sourceId).min, undefined);
  assert.equal(findCell(result, sourceId).max, undefined);
  assert.deepEqual(findCell(result, sourceId).children, payload);
  assert.deepEqual(usedTerminals(result), usedTerminals(layout));
  assert.deepEqual(layout, snapshot);
  assert.ok(nodes(result).every(node => nodes(layout).some(old => old.id === node.id)));
  safety(result);
});

test('ancestor destinations survive source removal and original boundaries track collapsed or emptied branches', () => {
  for (const index of [0, 1, 2]) {
    let layout = createLayout(2, 1, [chosen(1), chosen(2)]);
    const [first, source] = cells(layout).map(cell => cell.id);
    layout = splitCell(layout, source, 'down');
    const destination = layout.children[1].children[0];
    const branch = destination.children[1];
    const survivor = branch.children[1].id;
    Object.assign(branch, { size: { weight: 7 }, min: 40 });
    const result = moveCellToGroup(freeze(layout), source, destination.id, index);
    const target = nodes(result).find(node => node.id === destination.id);
    const expected = [first, survivor];
    expected.splice(index, 0, source);
    assert.deepEqual(target.children.map(node => node.id), expected);
    assert.equal(nodes(result).some(node => node.id === branch.id), false);
    assert.deepEqual(findCell(result, survivor).size, { weight: 7 });
    assert.equal(findCell(result, survivor).min, 40);
    assert.deepEqual(usedTerminals(result), usedTerminals(layout));
    safety(result);
  }
  // Removing the sole child of the first row deletes that branch before the
  // destination's original trailing boundary.
  const layout = createLayout(1, 2, [chosen(1), chosen(2)]);
  const [source, other] = cells(layout);
  const result = moveCellToGroup(freeze(layout), source.id, 'fv-board', 2);
  assert.deepEqual(result.children[1].children.map(node => node.id), [layout.children[1].children[1].id, source.id]);
  assert.deepEqual(addresses(result), [selection(other).terminal, selection(source).terminal]);
  safety(result);
});

test('promotion inserts after the old parent, collapses it, and stops at the board', () => {
  let layout = createLayout(2, 1, [chosen(1), chosen(2)]);
  const [one, two] = cells(layout).map(cell => cell.id);
  layout = splitCell(layout, two, 'down');
  const parent = nodes(layout).find(node => node.children?.some(child => child.id === two));
  const three = parent.children[1].id;
  const outer = layout.children[1].children[0];
  const result = promoteCell(freeze(layout), two);
  assert.deepEqual(nodes(result).find(node => node.id === outer.id).children.map(node => node.id), [one, three, two]);
  assert.equal(nodes(result).some(node => node.id === parent.id), false);
  const promotedAgain = promoteCell(freeze(result), two);
  assert.deepEqual(promotedAgain.children[1].children.map(node => node.id), [outer.id, two]);
  assert.deepEqual(promoteCell(freeze(promotedAgain), two), promotedAgain);
  assert.deepEqual(usedTerminals(promotedAgain), usedTerminals(layout));
  safety(promotedAgain);
});

test('existing single-child destinations are protected even when their ancestor collapses', () => {
  const layout = createLayout(2, 1, [chosen(1), chosen(2)]);
  const [source, target] = cells(layout);
  const ancestor = layout.children[1].children[0];
  const destination = { id: 'existing-destination', type: 'column', resizable: true, children: [target] };
  ancestor.children[1] = destination;
  Object.assign(ancestor, { size: { px: 450 }, min: 50 });
  target.size = { weight: 4 };
  const result = moveCellToGroup(freeze(layout), source.id, destination.id, 1);
  assert.equal(result.children[1].children[0].id, destination.id);
  assert.deepEqual(result.children[1].children[0].size, { px: 450 });
  assert.deepEqual(result.children[1].children[0].children.map(node => node.id), [target.id, source.id]);
  assert.deepEqual(findCell(result, target.id).size, { weight: 4 });
  safety(result);
});

test('same-group boundaries and sibling reordering retain sizing without collapsing the group', () => {
  const layout = createLayout(3, 1, [1, 2, 3].map(chosen));
  const parent = layout.children[1].children[0];
  parent.children.forEach((cell, i) => Object.assign(cell, { size: { weight: i + 2 }, min: i + 10, max: i + 100 }));
  const [a, b, c] = cells(layout).map(cell => cell.id);
  freeze(layout);
  for (const [index, order] of [[0, [a, b, c]], [1, [a, b, c]], [2, [b, a, c]], [3, [b, c, a]]]) {
    const result = moveCellToGroup(layout, a, parent.id, index);
    assert.deepEqual(cells(result).map(cell => cell.id), order);
    for (const cell of cells(result)) assert.deepEqual(cell, findCell(layout, cell.id));
    assert.equal(result.children[1].children[0].id, parent.id);
    safety(result);
  }
  assert.deepEqual(reorderCell(layout, a, -1), layout);
  assert.deepEqual(reorderCell(layout, c, 1), layout);
  assert.deepEqual(cells(reorderCell(layout, b, -1)).map(cell => cell.id), [b, a, c]);
  const forward = reorderCell(layout, a, 1);
  assert.deepEqual(cells(forward).map(cell => cell.id), [b, a, c]);
  assert.deepEqual(reorderCell(freeze(forward), a, -1), layout);
});

test('existing-group edits preserve folded tabs, body visibility, and all sixteen cells', () => {
  let layout = createLayout(4, 4, Array.from({ length: 16 }, (_, i) => chosen(i)));
  const source = cells(layout)[0].id;
  layout = renameCell(addTab(layout, source, chosen(16)), source, 'Folded');
  findCell(layout, source).children[0].hidden = false;
  Object.assign(findCell(layout, source), { size: { px: 400 }, min: 100, max: 600 });
  layout = toggleFoldCell(layout, source);
  const reordered = reorderCell(freeze(layout), source, 1);
  const restored = findCell(toggleFoldCell(reordered, source), source);
  assert.deepEqual(restored.size, { px: 400 });
  assert.equal(restored.min, 100);
  assert.equal(restored.max, 600);
  for (const result of [promoteCell(layout, source), moveCellToGroup(layout, source, 'fv-board', 4)]) {
    const cell = findCell(result, source);
    assert.equal(cells(result).length, MAX_CELLS);
    assert.equal(isFolded(cell), true);
    assert.equal(foldAxis(cell), 'column');
    assert.equal(cell.children[0].hidden, true);
    assert.deepEqual(cell.size, { px: 26 });
    assert.equal(cell.children[1].content.props.name, 'Folded');
    assert.deepEqual(panelTabs(cell), [chosen(0), chosen(16)]);
    assert.equal(activeTab(cell), 1);
    const unfolded = findCell(toggleFoldCell(result, source), source);
    assert.deepEqual(unfolded.size, { weight: 1 });
    assert.equal(unfolded.min, undefined);
    assert.equal(unfolded.max, undefined);
    assert.equal(unfolded.children[0].hidden, false);
    assert.deepEqual(usedTerminals(result), usedTerminals(layout));
    assertFocus(result);
  }
});

test('last-leaf group moves preserve the board and destination without losing the terminal', () => {
  const layout = freeze(createLayout(1, 1, [chosen(1)]));
  const id = cells(layout)[0].id;
  const parent = layout.children[1].children[0];
  for (const index of [0, 1]) assert.deepEqual(moveCellToGroup(layout, id, parent.id, index), layout);
  for (const operation of [tree => promoteCell(tree, id), tree => moveCellToGroup(tree, id, 'fv-board', 1)]) {
    const result = operation(layout);
    assert.equal(result.children[1].id, 'fv-board');
    assert.deepEqual(result.children[1].children.map(node => node.id), [id]);
    assert.deepEqual(addresses(result), addresses(layout));
    assert.deepEqual(promoteCell(freeze(result), id), result);
    safety(result);
  }
});

test('existing-group edits reject invalid IDs, targets, boundaries and reorder deltas immutably', () => {
  const layout = freeze(createLayout(2, 1, [chosen(1), chosen(2)]));
  const id = cells(layout)[0].id;
  const parent = layout.children[1].children[0];
  for (const missing of ['missing', undefined, null, ROOT, parent.id]) {
    assert.throws(() => moveCellToGroup(layout, missing, parent.id, 0), /not found/);
    assert.throws(() => promoteCell(layout, missing), /not found/);
    assert.throws(() => reorderCell(layout, missing, 1), /not found/);
  }
  for (const target of ['missing', undefined, null, ROOT, 'fv-toolbar', id, cells(layout)[0].children[0].id]) {
    assert.throws(() => moveCellToGroup(layout, id, target, 0), /group not found/);
  }
  for (const index of [-1, 3, 0.1, NaN, Infinity, '1', null, undefined]) {
    assert.throws(() => moveCellToGroup(layout, id, parent.id, index), /index.*integer/);
  }
  for (const delta of [0, -2, 2, 0.1, NaN, Infinity, '1', null, undefined]) {
    assert.throws(() => reorderCell(layout, id, delta), /delta/);
  }
  const invalid = structuredClone(layout);
  invalid.id = 'other';
  for (const operation of [tree => promoteCell(tree, id), tree => reorderCell(tree, id, 1), tree => moveCellToGroup(tree, id, parent.id, 0)]) {
    assert.throws(() => operation(invalid), /Invalid focus layout/);
  }
});

test('picker reservations include inactive terminals, excluding only the replaced active tab', () => {
  let layout = createLayout(2, 1, [chosen(1), chosen(2)]);
  const id = cells(layout)[0].id;
  layout = addTab(layout, id, chosen(3));
  assert.deepEqual(usedTerminals(layout), new Set([chosen(1).terminal, chosen(3).terminal, chosen(2).terminal]));
  assert.deepEqual(usedTerminals(layout, id), new Set([chosen(1).terminal, chosen(2).terminal]));
  layout = addTab(layout, id);
  assert.equal(usedTerminals(layout, id).size, 3);
});
