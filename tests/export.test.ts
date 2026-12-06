import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNode, validateDocument } from '../src/shared/model';
import { starterDocument } from '../src/shared/starter';
import { imageExport, selectionDocument } from '../src/shared/export';

test('exporting one frame includes its children and keeps the exact frame bounds', () => {
  const document = starterDocument();
  document.nodes.push(createNode('frame', { id: 'other-screen', x: 1000, y: 50 }));
  document.nodes.push(createNode('text', { id: 'other-text', parentId: 'other-screen', text: 'OTHER_SCREEN_SECRET' }));
  document.nodes.push(createNode('text', { id: 'outside-clip', parentId: 'frame-welcome', x: 2000, y: 0, text: 'OUTSIDE_FRAME' }));
  const result = imageExport(document, ['frame-welcome', 'headline'], { scope: 'selection' });
  assert.deepEqual(result.bounds, { x: 120, y: 90, width: 390, height: 710 });
  assert.ok(result.svg.includes('morrow'));
  assert.ok(!result.svg.includes('OTHER_SCREEN_SECRET'));
  assert.ok(!result.svg.includes('OUTSIDE_FRAME'));
});

test('module export includes only selected objects with their original relative spacing', () => {
  const document = starterDocument();
  const result = imageExport(document, ['headline', 'description'], { scope: 'selection' });
  assert.deepEqual(result.bounds, { x: 150, y: 492, width: 330, height: 155 });
  assert.ok(!result.svg.includes('morrow'));
  const standalone = selectionDocument(document, ['headline', 'description']);
  assert.equal(standalone.nodes.length, 2);
  assert.equal(standalone.nodes[0].x, 0); assert.equal(standalone.nodes[0].y, 0);
  assert.equal(standalone.nodes[1].y, 100);
  assert.ok(standalone.nodes.every(n => n.parentId === null));
  validateDocument(standalone);
});

test('an explicit crop preserves requested dimensions and omits completely outside content', () => {
  const document = starterDocument();
  const bounds = { x: 140, y: 170, width: 350, height: 260 };
  const result = imageExport(document, [], { scope: 'area', bounds });
  assert.deepEqual(result.bounds, bounds);
  assert.ok(result.svg.includes('a little'));
  assert.ok(!result.svg.includes('morrow'));
  assert.ok(!result.svg.includes('작은 시작이 만드는'));
  assert.throws(() => imageExport(document, [], { scope: 'area', bounds: { ...bounds, width: 0 } }));
  assert.throws(() => imageExport(document, [], { scope: 'selection' }));
});

test('standalone frame files preserve children, hidden content and locks without mutating the original', () => {
  const document = starterDocument();
  document.nodes.find(n => n.id === 'description')!.visible = false;
  document.nodes.find(n => n.id === 'start-button')!.locked = true;
  const before = structuredClone(document);
  const result = selectionDocument(document, ['frame-welcome', 'start-button']);
  assert.equal(result.nodes.length, document.nodes.length);
  assert.notEqual(result.id, document.id);
  assert.equal(result.nodes[0].x, 0); assert.equal(result.nodes[0].y, 0);
  assert.equal(result.nodes.find(n => n.id === 'description')!.visible, false);
  assert.equal(result.nodes.find(n => n.id === 'start-button')!.locked, true);
  assert.deepEqual(document, before);
});
