import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DocumentStore } from '../electron/store';
import { createNode, validateDocument } from '../src/shared/model';
import { starterDocument } from '../src/shared/starter';
import { documentSvg } from '../src/shared/svg';

test('a failed AI batch is atomic; successful batches share one undo step', () => {
  const store = new DocumentStore();
  const before = store.snapshot();
  assert.throws(() => store.edit({ expectedRevision: 0, label: 'invalid batch', operations: [
    { op: 'update', id: 'start-button', patch: { fill: '#123456' } },
    { op: 'update', id: 'missing-node', patch: { x: 20 } },
  ] }, 'ai'), /찾을 수/);
  assert.deepEqual(store.snapshot(), before);
  store.edit({ expectedRevision: 0, label: 'AI button restyle', operations: [
    { op: 'update', id: 'start-button', patch: { fill: '#123456' } },
    { op: 'update', id: 'headline', patch: { text: 'A new idea' } },
  ] }, 'ai');
  assert.equal(store.snapshot().activity[0].actor, 'ai');
  store.undo();
  assert.equal(store.snapshot().document.nodes.find(n => n.id === 'start-button')?.fill, '#7160D8');
  assert.equal(store.snapshot().document.nodes.find(n => n.id === 'headline')?.text, '작은 시작이 만드는\n더 나은 내일');
  assert.equal(store.snapshot().dirty, false);
  store.redo();
  assert.equal(store.snapshot().document.nodes.find(n => n.id === 'start-button')?.fill, '#123456');
});

test('stale AI edits are rejected, including across undo and document replacement', () => {
  const store = new DocumentStore();
  const edit = { expectedRevision: 0, label: 'move', operations: [{ op: 'update' as const, id: 'start-button', patch: { x: 50 } }] };
  store.edit(edit); assert.throws(() => store.edit(edit), /revision/);
  store.undo(); assert.throws(() => store.edit(edit), /revision/);
  const revision = store.snapshot().document.revision;
  store.load(starterDocument());
  assert.ok(store.snapshot().document.revision > revision);
  assert.throws(() => store.edit({ ...edit, expectedRevision: revision }), /revision/);
});

test('cyclic or missing frame ancestry cannot corrupt a document', () => {
  const store = new DocumentStore();
  assert.throws(() => store.edit({ expectedRevision: 0, label: 'cycle', operations: [{ op: 'update', id: 'frame-welcome', patch: { parentId: 'frame-welcome' } }] }), /순환/);
  assert.equal(store.snapshot().document.revision, 0);
  const document = starterDocument(); document.nodes[0].parentId = 'missing';
  assert.throws(() => validateDocument(document), /부모/);
});

test('deleting a frame removes its subtree; undo restores it; frame locks protect children', () => {
  const store = new DocumentStore();
  const count = store.snapshot().document.nodes.length;
  store.edit({ expectedRevision: 0, label: 'delete frame', operations: [{ op: 'delete', id: 'frame-welcome' }] });
  assert.equal(store.snapshot().document.nodes.length, 0);
  store.undo(); assert.equal(store.snapshot().document.nodes.length, count);
  store.edit({ expectedRevision: 2, label: 'lock frame', operations: [{ op: 'update', id: 'frame-welcome', patch: { locked: true } }] });
  assert.throws(() => store.edit({ expectedRevision: 3, label: 'move child', operations: [{ op: 'update', id: 'start-button', patch: { x: 123 } }] }), /잠긴/);
});

test('an edit during a save remains dirty, and saved state is restored by undo', () => {
  const store = new DocumentStore(); const saved = store.snapshot().document;
  store.edit({ expectedRevision: 0, label: 'edit during IO', operations: [{ op: 'update', id: 'headline', patch: { text: 'unsaved' } }] });
  store.markSaved('C:/example.laymori', saved);
  assert.equal(store.snapshot().dirty, true);
  store.undo(); assert.equal(store.snapshot().dirty, false);
});

test('import/export cannot inject XML or fetch a remote image', () => {
  assert.throws(() => createNode('image', { imageData: 'https://example.com/private.png' }));
  const document = starterDocument(); document.nodes.find(n => n.id === 'headline')!.text = '<script>alert("x")</script>';
  const { svg } = documentSvg(document);
  assert.ok(!svg.includes('<script>'));
  assert.ok(svg.includes('&lt;script&gt;'));
  assert.ok(svg.includes('clipPath'));
});
