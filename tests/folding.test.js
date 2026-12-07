import test from 'node:test';
import assert from 'node:assert/strict';
import { createLayout, cells, findCell, toggleFoldCell, isFolded, foldAxis, normalizeLayout, assertFocus, splitCell, addTab, panelTabs, moveCell, reshape, removeCell, addCell, directionalCell, titleSide } from '../native/mods/focus-view/model.js';

test('folding preserves authored sizing and survives serialization', () => {
  const tree = createLayout(2, 1);
  const cell = cells(tree)[0];
  cell.size = { weight: 3 }; cell.min = 200; cell.max = 900;
  const original = JSON.stringify(tree);
  const folded = toggleFoldCell(tree, cell.id);
  const compact = findCell(folded, cell.id);
  assert.equal(isFolded(compact), true);
  assertCompact(compact);
  assert.doesNotThrow(() => assertFocus(folded));
  assert.equal(JSON.stringify(tree), original);
  assert.deepEqual(toggleFoldCell(normalizeLayout(JSON.parse(JSON.stringify(folded))), cell.id), tree);
});

test('vertical subdivisions fold to a thin name line and split expands first', () => {
  const tree = createLayout(1, 1);
  const id = cells(tree)[0].id;
  const divided = splitCell(tree, id, 'down');
  const folded = toggleFoldCell(divided, id);
  assertCompact(findCell(folded, id), 'column');
  const split = splitCell(folded, id, 'right');
  assert.equal(isFolded(findCell(split, id)), false);
  assert.equal(foldAxis(findCell(split, id)), null);
  assert.equal(findCell(split, id).children[0].hidden, undefined);
});

test('folded cells retain all tabs', () => {
  let tree = createLayout(2, 1);
  const id = cells(tree)[0].id;
  tree = addTab(tree, id, null);
  const folded = toggleFoldCell(tree, id);
  assert.deepEqual(panelTabs(findCell(folded, id)), [null, null]);
  assert.deepEqual(toggleFoldCell(folded, id), tree);
  assert.throws(() => toggleFoldCell(tree, 'missing'), /not found/);
});

function assertCompact(cell, axis = 'row') {
  assert.equal(isFolded(cell), true);
  assert.deepEqual(cell.size, { px: 26 });
  assert.equal(cell.min, 26);
  assert.equal(cell.max, 26);
  assert.equal(cell.children[0].hidden, true);
  assert.equal(foldAxis(cell), axis);
  if (axis === 'row') assert.equal(Object.hasOwn(cell.children[1], 'size'), false);
  else assert.deepEqual(cell.children[1].size, { px: 22 });
}

function sizing(cell) {
  return Object.fromEntries(['size', 'min', 'max'].filter(key => Object.hasOwn(cell, key)).map(key => [key, cell[key]]));
}

test('normalization upgrades legacy fold presentation without changing saved sizing', () => {
  const tree = createLayout(2, 1);
  const cell = cells(tree)[0];
  cell.size = { px: 370 }; cell.min = 200; cell.max = 500;
  cell.children[0].hidden = false;
  const folded = toggleFoldCell(tree, cell.id);
  const legacy = findCell(folded, cell.id);
  legacy.size = { px: 140 }; legacy.min = 140; legacy.max = 140;
  legacy.children[1].size = { px: 22 };
  const normalized = normalizeLayout(folded);
  assertCompact(findCell(normalized, cell.id));
  assert.deepEqual(toggleFoldCell(normalized, cell.id), tree);
  assert.deepEqual(normalizeLayout(normalized), normalized);
});

test('moving a folded cell exchanges authored slot sizes, not fold constraints', () => {
  const tree = createLayout(2, 1);
  const [first, second] = cells(tree);
  first.size = { weight: 3 }; first.min = 100; first.max = 900;
  second.size = { px: 420 }; second.min = 210;
  const folded = toggleFoldCell(tree, first.id);
  const before = JSON.stringify(folded);
  const moved = moveCell(folded, first.id, 'right');
  assert.deepEqual(cells(moved).map(cell => cell.id), [second.id, first.id]);
  assertCompact(findCell(moved, first.id));
  assert.deepEqual(sizing(findCell(moved, second.id)), sizing(first));
  const unfolded = toggleFoldCell(moved, first.id);
  assert.deepEqual(sizing(findCell(unfolded, first.id)), sizing(second));
  assert.deepEqual(moveCell(moved, first.id, 'left'), folded);
  assert.equal(JSON.stringify(folded), before);
});

test('moving across split axes updates folded header orientation', () => {
  const tree = createLayout(2, 1);
  const [first, second] = cells(tree);
  first.size = { weight: 3 }; first.min = 100;
  const divided = splitCell(tree, second.id, 'down');
  const folded = toggleFoldCell(divided, first.id);
  const moved = moveCell(folded, first.id, 'right');
  assertCompact(findCell(moved, first.id), 'column');
  const unfolded = toggleFoldCell(moved, first.id);
  assert.deepEqual(sizing(findCell(unfolded, first.id)), { size: { weight: 1 } });
  assert.deepEqual(sizing(findCell(moved, second.id)), sizing(first));
  const stale = structuredClone(moved);
  const cell = findCell(stale, first.id);
  cell.children[1].content.props.folded.axis = 'row';
  delete cell.children[1].size;
  assertCompact(findCell(normalizeLayout(stale), first.id), 'column');
});

test('moving two folded cells preserves independent body visibility and slot sizes', () => {
  let tree = createLayout(2, 1);
  const [first, second] = cells(tree);
  first.size = { weight: 2 };
  second.size = { weight: 5 };
  second.children[0].hidden = false;
  tree = toggleFoldCell(toggleFoldCell(tree, first.id), second.id);
  const moved = moveCell(tree, first.id, 'right');
  cells(moved).forEach(cell => assertCompact(cell));
  const unfolded = toggleFoldCell(toggleFoldCell(moved, first.id), second.id);
  assert.deepEqual(sizing(findCell(unfolded, first.id)), sizing(second));
  assert.deepEqual(sizing(findCell(unfolded, second.id)), sizing(first));
  assert.equal(findCell(unfolded, first.id).children[0].hidden, undefined);
  assert.equal(findCell(unfolded, second.id).children[0].hidden, false);
});

test('reshape keeps folds compact and resets their saved sizing for the new grid', () => {
  const tree = createLayout(2, 1);
  const cell = cells(tree)[0];
  cell.size = { px: 400 }; cell.min = 150; cell.max = 600;
  const folded = toggleFoldCell(tree, cell.id);
  const reshaped = reshape(folded, 1, 2);
  assertCompact(findCell(reshaped, cell.id));
  const unfolded = toggleFoldCell(reshaped, cell.id);
  assert.deepEqual(sizing(findCell(unfolded, cell.id)), { size: { weight: 1 } });
  assert.deepEqual(findCell(folded, cell.id).children[1].content.props.folded,
    { size: { px: 400 }, min: 150, max: 600, axis: 'row' });
});

test('removing a sibling gives a folded survivor the collapsed split authored sizing', () => {
  for (const constrained of [false, true]) {
    const tree = createLayout(1, 1);
    const id = cells(tree)[0].id;
    const divided = splitCell(tree, id, 'down');
    const wrapper = divided.children[1].children[0].children[0];
    if (constrained) { wrapper.size = { px: 640 }; wrapper.min = 120; wrapper.max = 800; }
    else for (const key of ['size', 'min', 'max']) delete wrapper[key];
    const survivor = findCell(divided, id);
    survivor.size = { weight: 7 }; survivor.min = 300;
    const sibling = cells(divided).find(cell => cell.id !== id).id;
    const folded = toggleFoldCell(divided, id);
    assertCompact(findCell(folded, id), 'column');
    const removed = removeCell(folded, sibling);
    assertCompact(findCell(removed, id));
    assert.deepEqual(sizing(findCell(toggleFoldCell(removed, id), id)), sizing(wrapper));
    assert.deepEqual(sizing(findCell(toggleFoldCell(folded, id), id)), sizing(survivor));
  }
});

test('folding does not skew approximate navigation geometry or title alignment', () => {
  const tree = createLayout(2, 2);
  const ids = cells(tree).map(cell => cell.id);
  const folded = toggleFoldCell(tree, ids[0]);
  for (const id of ids) {
    assert.equal(titleSide(folded, id), titleSide(tree, id));
    for (const direction of ['left', 'right', 'up', 'down']) {
      assert.equal(directionalCell(folded, id, direction, new Set()), directionalCell(tree, id, direction, new Set()));
    }
  }
});

test('adding cells and directional navigation do not unfold existing cells', () => {
  const tree = createLayout(2, 1);
  const [first, second] = cells(tree);
  first.size = { weight: 4 }; first.min = 80;
  const folded = toggleFoldCell(tree, first.id);
  const before = JSON.stringify(folded);
  assert.equal(directionalCell(folded, second.id, 'left', new Set()), first.id);
  assert.equal(JSON.stringify(folded), before);
  const added = addCell(folded);
  assertCompact(findCell(added, first.id));
  assert.deepEqual(sizing(findCell(toggleFoldCell(added, first.id), first.id)), sizing(first));
});
