import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNode } from '../src/shared/model';
import { nodesInSelectionBox, selectionBox } from '../src/shared/selection';

const nodes = [
  createNode('frame', { id: 'frame', x: 100, y: 50, width: 400, height: 400 }),
  createNode('rectangle', { id: 'a', parentId: 'frame', x: 20, y: 30, width: 40, height: 40 }),
  createNode('rectangle', { id: 'b', parentId: 'frame', x: 90, y: 30, width: 40, height: 40 }),
  createNode('rectangle', { id: 'partly-outside', parentId: 'frame', x: 150, y: 30, width: 100, height: 40 }),
  createNode('rectangle', { id: 'hidden', parentId: 'frame', x: 20, y: 30, width: 40, height: 40, visible: false }),
  createNode('rectangle', { id: 'locked', parentId: 'frame', x: 20, y: 30, width: 40, height: 40, locked: true }),
];

test('marquee uses parent-relative coordinates and selects fully enclosed elements in either drag direction', () => {
  const box = selectionBox({ x: 270, y: 130 }, { x: 110, y: 70 });
  assert.deepEqual(nodesInSelectionBox(nodes, box), ['a', 'b']);
  assert.deepEqual(nodesInSelectionBox(nodes, box, 'frame'), ['a', 'b']);
});

test('a whole frame selects once, while a drag inside it selects its children', () => {
  const box = { x: 0, y: 0, width: 600, height: 600 };
  assert.deepEqual(nodesInSelectionBox(nodes, box), ['frame']);
  assert.deepEqual(nodesInSelectionBox(nodes, box, 'frame'), ['a', 'b', 'partly-outside']);
});

test('hidden or locked ancestor frames exclude their descendants', () => {
  const box = { x: 0, y: 0, width: 600, height: 600 };
  for (const patch of [{ visible: false }, { locked: true }]) {
    const changed = nodes.map(n => n.id === 'frame' ? { ...n, ...patch } : n);
    assert.deepEqual(nodesInSelectionBox(changed, box), []);
  }
});
