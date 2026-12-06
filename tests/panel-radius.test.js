import test from 'node:test';
import assert from 'node:assert/strict';
import { createLayout, cells, normalizeLayout } from '../native/mods/focus-view/model.js';

test('panels use subtle rounding and upgrade saved square panels without other changes', () => {
  const layout = createLayout();
  assert.ok(cells(layout).every(cell => cell.radius === 4));
  const saved = structuredClone(layout);
  for (const cell of cells(saved)) delete cell.radius;
  assert.deepEqual(normalizeLayout(saved), layout);
  assert.ok(cells(saved).every(cell => !Object.hasOwn(cell, 'radius')));
});
