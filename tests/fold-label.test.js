import test from 'node:test';
import assert from 'node:assert/strict';
import { foldLabelSvg } from '../native/mods/focus-view/fold-label.js';

test('folded names use one 90 degree rotation with font outlines, not stacked letters', () => {
  const label = foldLabelSvg('Build');
  assert.match(label.source, /rotate\(90\)/);
  assert.equal((label.source.match(/rotate/g) ?? []).length, 1);
  assert.equal((label.source.match(/<path /g) ?? []).length, 5);
  assert.doesNotMatch(label.source, /<text/);
  assert.ok(label.length > 24);
  assert.match(label.source, /width="18"/);
});

test('label content cannot inject SVG and Unicode uses bundled glyphs', () => {
  const label = foldLabelSvg('<script>alert("x")</script> & Привет');
  assert.doesNotMatch(label.source, /<script|alert|Привет/);
  assert.match(label.source, /<path /);
  assert.ok(Number.isFinite(label.length));
  assert.doesNotThrow(() => foldLabelSvg('工作 🚀'));
  assert.equal(foldLabelSvg('').length, 24);
});
