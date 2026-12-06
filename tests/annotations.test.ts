import { test } from 'node:test';
import assert from 'node:assert/strict';
import { arrowFromPoints, arrowGeometry, textLayout } from '../src/shared/annotations';
import { createNode, validateDocument } from '../src/shared/model';
import { starterDocument } from '../src/shared/starter';
import { boundsFor, documentSvg } from '../src/shared/svg';
import { DocumentStore } from '../electron/store';
import { copyFragment, planPaste } from '../src/shared/clipboard';

test('arrows preserve start/end direction in every quadrant including horizontal and vertical', () => {
  for (const type of ['arrow', 'curved-arrow'] as const) for (const end of [{ x: 400, y: 300 }, { x: -40, y: 300 }, { x: -40, y: -100 }, { x: 400, y: -100 }, { x: 100, y: 300 }, { x: 400, y: 100 }]) {
    const start = { x: 100, y: 100 }, n = arrowFromPoints(createNode(type), start, end), g = arrowGeometry(n);
    assert.ok(Math.abs(n.x + g.start.x - start.x) < 1e-8);
    assert.ok(Math.abs(n.y + g.start.y - start.y) < 1e-8);
    assert.ok(Math.abs(n.x + g.end.x - end.x) < 1e-8);
    assert.ok(Math.abs(n.y + g.end.y - end.y) < 1e-8);
    assert.ok(n.width > 0 && n.height > 0);
    const tangent = type === 'arrow' ? { x: g.end.x - g.start.x, y: g.end.y - g.start.y } : { x: g.end.x - g.control.x, y: g.end.y - g.control.y };
    const base = { x: (g.head[1].x + g.head[2].x) / 2, y: (g.head[1].y + g.head[2].y) / 2 };
    assert.ok((g.end.x - base.x) * tangent.x + (g.end.y - base.y) * tangent.y > 0);
  }
});

test('curve control can cross endpoints while arrowhead export remains within bounds', () => {
  const n = arrowFromPoints(createNode('curved-arrow', { strokeWidth: 20 }), { x: 30, y: 80 }, { x: 200, y: 90 }, { x: -200, y: -300 });
  const g = arrowGeometry(n), bounds = boundsFor([n], [n]);
  assert.equal(g.control.x + n.x, -200); assert.equal(g.control.y + n.y, -300);
  for (const p of g.head) {
    assert.ok(n.x + p.x >= bounds.x && n.x + p.x <= bounds.x + bounds.width);
    assert.ok(n.y + p.y >= bounds.y && n.y + p.y <= bounds.y + bounds.height);
  }
  const document = { ...starterDocument(), nodes: [n] };
  const svg = documentSvg(document).svg;
  assert.ok(svg.includes(`d="${g.path}"`)); assert.ok(svg.includes(`points="${g.headPoints}"`));
  assert.ok(!svg.includes('<rect'));
});

test('human and AI note edits wrap Korean text and grow the same undoable height', () => {
  const note = createNode('callout', { id: 'note', width: 160, height: 60, text: '짧은 설명' });
  const store = new DocumentStore({ ...starterDocument(), nodes: [note] });
  const text = '필수 입력값을 모두 작성해야 저장할 수 있습니다. 실패하면 입력값을 유지하고 오류를 표시합니다.\n다시 시도할 수 있습니다.';
  store.edit({ expectedRevision: 0, label: 'AI requirement note', operations: [{ op: 'update', id: 'note', patch: { text } }] }, 'ai');
  const changed = store.snapshot().document.nodes[0];
  assert.ok(textLayout(changed).lines.length > 4);
  assert.ok(changed.height >= textLayout(changed).requiredHeight);
  const svg = documentSvg(store.snapshot().document).svg;
  assert.ok(svg.includes('clip-path="url(#note-text-note)"'));
  assert.equal((svg.match(/<tspan /g) ?? []).length, textLayout(changed).lines.length);
  store.undo(); assert.equal(store.snapshot().document.nodes[0].text, '짧은 설명'); assert.equal(store.snapshot().document.nodes[0].height, 60);
  store.redo();
  store.edit({ expectedRevision: store.snapshot().document.revision, label: 'Narrow note', operations: [{ op: 'update', id: 'note', patch: { width: 100, fontSize: 20 } }] });
  const narrow = store.snapshot().document.nodes[0]; assert.ok(narrow.height > changed.height);
});

test('existing documents acquire arrow defaults and annotation geometry survives JSON round trips', () => {
  const document = starterDocument();
  const old = JSON.parse(JSON.stringify(document));
  for (const n of old.nodes) for (const key of Object.keys(n)) if (key.startsWith('arrow')) delete n[key];
  assert.equal(validateDocument(old).nodes[0].arrowEndX, 0.94);
  const arrow = arrowFromPoints(createNode('curved-arrow'), { x: 20, y: 10 }, { x: -30, y: 200 }, { x: 300, y: 400 });
  document.nodes.push(arrow, createNode('callout'));
  assert.deepEqual(validateDocument(JSON.parse(JSON.stringify(document))), document);
});

test('pasting an arrow and note preserves geometry and their spacing with new IDs', () => {
  const arrow = arrowFromPoints(createNode('curved-arrow'), { x: 10, y: 20 }, { x: 300, y: 200 });
  const note = createNode('callout', { x: 350, y: 150 });
  const document = { ...starterDocument(), nodes: [arrow, note] };
  const fragment = copyFragment(document, [arrow.id, note.id])!;
  const paste = planPaste(fragment, document, []);
  const store = new DocumentStore(document);
  store.edit({ expectedRevision: 0, label: 'Paste annotations', operations: paste.operations });
  const copies = store.snapshot().document.nodes.filter(n => paste.selectedIds.includes(n.id));
  const copy = copies.find(n => n.type === 'curved-arrow')!, copiedNote = copies.find(n => n.type === 'callout')!;
  assert.notEqual(copy.id, arrow.id); assert.equal(copy.x, arrow.x + 24); assert.equal(copy.arrowControlY, arrow.arrowControlY);
  assert.equal(copiedNote.x - copy.x, note.x - arrow.x); assert.equal(copiedNote.text, note.text);
  store.undo(); assert.equal(store.snapshot().document.nodes.length, 2);
});
