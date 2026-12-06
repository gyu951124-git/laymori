import { waitForCondition } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(path.join(root, 'work'), { recursive: true });
const work = await mkdtemp(path.join(root, 'work', 'marquee-'));
const env = { ...process.env, LAYMORI_USER_DATA: path.join(work, 'user-data'), LAYMORI_MCP_PORT: String(49500 + process.pid % 300), LAYMORI_TEST_MODE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({ executablePath: process.env.LAYMORI_TEST_EXE || electronPath, args: process.env.LAYMORI_TEST_EXE ? [] : [root], env });
const checks = [];
try {
  const page = await app.firstWindow();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('.canvas');
  const initial = await page.evaluate(() => window.laymori.getSnapshot());
  const frame = { ...initial.document.nodes[0], id: 'marquee-frame', x: 100, y: 100, width: 600, height: 500, radius: 0 };
  const shape = initial.document.nodes.find(n => n.type === 'rectangle');
  const make = (id, x, y, patch = {}) => ({ ...shape, id, name: id, parentId: frame.id, x, y, width: 60, height: 40, ...patch });
  const fixture = { ...initial.document, nodes: [frame, make('a', 40, 80), make('b', 130, 80), make('c', 250, 80), make('locked', 40, 140, { locked: true }), make('hidden', 130, 140, { visible: false })] };
  const file = path.join(work, 'fixture.laymori'); await writeFile(file, JSON.stringify(fixture));
  await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, file);
  await page.getByRole('button', { name: '열기 (Ctrl+O)', exact: true }).click();
  await page.waitForSelector('.canvas g[data-node-id="marquee-frame"]');
  const revision = await page.evaluate(() => window.laymori.getSnapshot().then(s => s.document.revision));
  const point = ([x, y]) => page.evaluate(([x, y]) => {
    const matrix = document.querySelector('.canvas g[data-node-id="marquee-frame"]').getScreenCTM();
    return { x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f };
  }, [x, y]);
  const expectSelection = async ids => {
    await waitForCondition(page, async ids => window.laymori.getSnapshot().then(s => [...s.selection].sort().join() === [...ids].sort().join()), ids);
  };
  const boxDrag = async (start, end, shift = false, inspect = false) => {
    const a = await point(start), b = await point(end);
    if (shift) await page.keyboard.down('Shift');
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 });
    if (inspect) { await page.waitForSelector('[data-testid="selection-marquee"]'); await page.screenshot({ path: path.join(work, 'marquee.png') }); }
    await page.mouse.up(); if (shift) await page.keyboard.up('Shift');
  };

  await boxDrag([20, 60], [210, 190], false, true);
  await expectSelection(['a', 'b']);
  checks.push('Drag inside a frame selects fully enclosed children, excluding hidden/locked elements');
  await boxDrag([210, 190], [20, 60]); await expectSelection(['a', 'b']);
  checks.push('Reverse-direction drag selects the same elements');
  await boxDrag([230, 60], [330, 130], true); await expectSelection(['a', 'b', 'c']);
  checks.push('Shift-drag adds to the existing selection');

  const start = await point([350, 250]), end = await point([450, 350]);
  await page.mouse.move(start.x, start.y); await page.mouse.down(); await page.mouse.move(end.x, end.y, { steps: 4 });
  await page.waitForSelector('[data-testid="selection-marquee"]'); await page.keyboard.press('Escape'); await page.mouse.up();
  await expectSelection(['a', 'b', 'c']);
  assert.equal(await page.locator('[data-testid="selection-marquee"]').count(), 0);
  checks.push('Escape cancels a pending marquee and preserves the previous selection');

  await boxDrag([230, 60], [330, 130]); await expectSelection(['c']);
  checks.push('A regular marquee replaces the previous selection');
  await boxDrag([350, 250], [450, 350]); await expectSelection([]);
  checks.push('An empty marquee clears the selection');
  await boxDrag([-15, -15], [615, 515]); await expectSelection(['marquee-frame']);
  checks.push('Enclosing a whole frame selects the frame without duplicate child selections');
  assert.equal(await page.evaluate(() => window.laymori.getSnapshot().then(s => s.document.revision)), revision);
  checks.push('Selection gestures never create document edits or undo steps');

  await boxDrag([20, 60], [210, 190]); await expectSelection(['a', 'b']);
  await page.waitForSelector('[data-testid="selection-move-target"]');
  const state = () => page.evaluate(() => window.laymori.getSnapshot());
  const positionOf = (snapshot, id) => { const n = snapshot.document.nodes.find(n => n.id === id); return { x: n.x, y: n.y }; };
  const beforeGroup = await state();
  const border = await point([115, 80]);
  const target = await page.evaluate(({ x, y }) => { const element = document.elementFromPoint(x, y); return { moveTarget: !!element?.closest('[data-selection-move]'), cursor: element ? getComputedStyle(element).cursor : '' }; }, border);
  assert.equal(target.moveTarget, true); assert.equal(target.cursor, 'move');
  await page.mouse.move(border.x, border.y); await page.mouse.down();
  await page.mouse.move(border.x + 24, border.y + 12); await page.mouse.up();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'a').x === 60));
  const afterBorder = await state();
  assert.deepEqual(positionOf(afterBorder, 'a'), { x: 60, y: 90 });
  assert.deepEqual(positionOf(afterBorder, 'b'), { x: 150, y: 90 });
  assert.deepEqual(positionOf(afterBorder, 'locked'), positionOf(beforeGroup, 'locked'));
  assert.deepEqual(positionOf(afterBorder, 'c'), positionOf(beforeGroup, 'c'));
  assert.equal(afterBorder.document.revision, beforeGroup.document.revision + 1);
  await expectSelection(['a', 'b']);
  checks.push('Selection border shows a move cursor and drags all selected elements in one transaction');

  await page.getByRole('button', { name: '실행 취소 (Ctrl+Z)', exact: true }).click();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'a').x === 40));
  assert.deepEqual(positionOf(await state(), 'b'), { x: 130, y: 80 });
  await page.getByRole('button', { name: '다시 실행 (Ctrl+Shift+Z)', exact: true }).click();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'a').x === 60));
  checks.push('A group move is undone and redone as one step');

  const gapStart = await point([135, 110]), gapEnd = await point([145, 115]);
  await page.mouse.move(gapStart.x, gapStart.y); await page.mouse.down();
  await page.mouse.move(gapEnd.x, gapEnd.y); await page.mouse.up();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'a').x === 70));
  assert.deepEqual(positionOf(await state(), 'b'), { x: 160, y: 95 });
  await expectSelection(['a', 'b']);
  assert.equal(await page.locator('[data-testid="selection-marquee"]').count(), 0);
  checks.push('Dragging a blank gap inside the selection moves the group instead of starting a marquee');

  const elementStart = await point([100, 115]), elementEnd = await point([110, 120]);
  await page.mouse.move(elementStart.x, elementStart.y); await page.mouse.down();
  await page.mouse.move(elementEnd.x, elementEnd.y); await page.mouse.up();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'a').x === 80));
  assert.deepEqual(positionOf(await state(), 'b'), { x: 170, y: 100 });
  await expectSelection(['a', 'b']);
  checks.push('Dragging any selected element preserves and moves the whole selection');
  await page.screenshot({ path: path.join(work, 'group-moved.png') });

  const label = await page.locator('.canvas text[data-frame-label][data-node-id="marquee-frame"]').boundingBox();
  await page.mouse.move(label.x + 20, label.y + label.height / 2); await page.mouse.down();
  await page.mouse.move(label.x + 50, label.y + label.height / 2 + 15, { steps: 5 }); await page.mouse.up();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'marquee-frame').x > 100));
  checks.push('Frame labels still support dragging a whole frame');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, work }, null, 2));
} catch (error) {
  await app.windows()[0]?.screenshot({ path: path.join(work, 'failure.png') }).catch(() => {});
  console.error('MARQUEE FAILED', error, work); process.exitCode = 1;
} finally { await app.close(); }
