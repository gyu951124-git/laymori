import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFragment, planPaste, validateFragment } from '../src/shared/clipboard';
import { createNode, validateDocument, type DesignDocument } from '../src/shared/model';
import { starterDocument } from '../src/shared/starter';
import { DocumentStore } from '../electron/store';

test('copying parent and child together includes the subtree only once, remaps IDs and preserves nested locks', () => {
  const document = starterDocument();
  document.nodes.push(createNode('frame', { id: 'nested', parentId: 'frame-welcome', x: 50, y: 50, width: 200, height: 200, locked: true }));
  document.nodes.push(createNode('text', { id: 'nested-text', parentId: 'nested', x: 10, y: 10 }));
  const original = structuredClone(document);
  const fragment = copyFragment(document, ['frame-welcome', 'headline'])!;
  assert.equal(fragment.roots.length, 1);
  assert.equal(fragment.nodes.length, document.nodes.length);
  const store = new DocumentStore(document);
  const plan = planPaste(fragment, document, ['frame-welcome']);
  store.edit({ expectedRevision: 0, label: 'paste tree', operations: plan.operations });
  const result = store.snapshot().document;
  assert.equal(result.nodes.length, document.nodes.length * 2);
  assert.equal(new Set(result.nodes.map(n => n.id)).size, result.nodes.length);
  const nestedCopy = result.nodes.find(n => n.name === '프레임' && n.id !== 'nested' && n.locked)!;
  assert.ok(nestedCopy);
  assert.ok(result.nodes.some(n => n.parentId === nestedCopy.id && n.text === '새로운 아이디어'));
  assert.deepEqual(document, original);
});

test('same-document paste retains the source parent and offsets the roots together', () => {
  const document = starterDocument();
  const fragment = copyFragment(document, ['headline', 'description'])!;
  const plan = planPaste(fragment, document, []);
  const copies = plan.operations.map(op => { assert.equal(op.op, 'add'); return op.node; });
  assert.ok(copies.every(n => n.parentId === 'frame-welcome'));
  const headline = document.nodes.find(n => n.id === 'headline')!;
  assert.equal(copies[0].x, headline.x + 24);
  assert.equal(copies[0].y, headline.y + 24);
  const repeated = planPaste(fragment, document, [], 48).operations[0];
  assert.equal(repeated.op, 'add'); assert.equal(repeated.node.x, headline.x + 48);
});

test('cross-document paste has no dangling source references and supports a selected destination frame', () => {
  const source = starterDocument();
  const fragment = copyFragment(source, ['headline', 'description'])!;
  const target: DesignDocument = { ...starterDocument(), nodes: [] };
  const plan = planPaste(fragment, target, []);
  const copies = plan.operations.map(op => { assert.equal(op.op, 'add'); return op.node; });
  validateDocument({ ...target, nodes: copies });
  assert.ok(copies.every(n => n.parentId === null));
  assert.equal(copies[0].x, 120 + 30 + 24);
  const frame = createNode('frame', { id: 'destination', x: 1000, y: 1000 });
  target.nodes.push(frame);
  const inside = planPaste(fragment, target, ['destination']).operations.map(op => { assert.equal(op.op, 'add'); return op.node; });
  assert.ok(inside.every(n => n.parentId === 'destination'));
  assert.equal(inside[0].x, 24); assert.equal(inside[0].y, 24);
  assert.equal(inside[1].y - inside[0].y, 100);
});

test('invalid clipboard trees and remote image references are rejected', () => {
  const document = starterDocument();
  const fragment = copyFragment(document, ['frame-welcome'])!;
  assert.throws(() => validateFragment({ ...fragment, roots: [] }));
  const invalid = structuredClone(fragment); invalid.nodes[0].parentId = invalid.nodes[0].id;
  assert.throws(() => validateFragment(invalid));
  const remote = structuredClone(fragment); remote.nodes[0].imageData = 'https://example.com/private.png';
  assert.throws(() => validateFragment(remote));
});
