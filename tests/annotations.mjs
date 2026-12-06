import { waitForCondition } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(path.join(root, 'work'), { recursive: true });
const work = await mkdtemp(path.join(root, 'work', 'annotations-'));
const env = { ...process.env, LAYMORI_USER_DATA: path.join(work, 'user-data'), LAYMORI_MCP_PORT: String(50300 + process.pid % 200), LAYMORI_TEST_MODE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ executablePath: process.env.LAYMORI_TEST_EXE || electronPath, args: process.env.LAYMORI_TEST_EXE ? [] : [root], env });
const checks = [];
try {
  const page = await app.firstWindow(), errors = [];
  page.setDefaultTimeout(8000); page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('.canvas');
  const state = () => page.evaluate(() => window.laymori.getSnapshot());
  const initial = await state();
  const frame = { ...initial.document.nodes[0], id: 'screen', x: 0, y: 0, width: 400, height: 400 };
  const button = { ...initial.document.nodes.find(n => n.type === 'button'), id: 'save', parentId: 'screen', x: 190, y: 140, width: 120, text: '저장' };
  const fixture = path.join(work, 'fixture.laymori');
  await writeFile(fixture, JSON.stringify({ ...initial.document, nodes: [frame, button] }));
  const openFile = async file => {
    await app.evaluate(({ dialog }, file) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] }); dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); }, file);
    await page.getByRole('button', { name: '열기 (Ctrl+O)', exact: true }).click();
    await waitForCondition(page, async file => (await window.laymori.getSnapshot()).filePath === file, file);
  };
  await openFile(fixture);
  const choose = async ids => {
    await page.evaluate(ids => window.laymori.select(ids), ids);
    await page.waitForFunction(ids => document.querySelectorAll('.layer-row.selected').length === ids.length, ids);
  };
  const point = p => page.evaluate(p => {
    const m = document.querySelector('.canvas > g').getScreenCTM();
    return { x: m.a * p.x + m.e, y: m.d * p.y + m.f, zoom: m.a };
  }, p);
  const drag = async (a, b) => { await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 8 }); await page.mouse.up(); };
  const draw = async (key, a, b, count) => {
    await page.keyboard.press(key); await drag(await point(a), await point(b));
    await waitForCondition(page, async count => (await window.laymori.getSnapshot()).document.nodes.length === count, count);
    const s = await state(); return s.document.nodes.find(n => n.id === s.selection[0]);
  };
  const endpoint = (n, which) => ({ x: n.x + n.width * n[which === 'start' ? 'arrowStartX' : which === 'end' ? 'arrowEndX' : 'arrowControlX'], y: n.y + n.height * n[which === 'start' ? 'arrowStartY' : which === 'end' ? 'arrowEndY' : 'arrowControlY'] });
  const close = (actual, expected) => { assert.ok(Math.abs(actual.x - expected.x) < 2, `${JSON.stringify(actual)} != ${JSON.stringify(expected)}`); assert.ok(Math.abs(actual.y - expected.y) < 2); };

  const straight = await draw('a', { x: 300, y: 160 }, { x: 510, y: 120 }, 3);
  assert.equal(straight.type, 'arrow'); assert.equal(straight.parentId, null);
  close(endpoint(straight, 'start'), { x: 300, y: 160 }); close(endpoint(straight, 'end'), { x: 510, y: 120 });
  assert.equal(await page.locator('[data-arrow-point]').count(), 2);
  assert.equal(await page.locator('[data-handle]').count(), 0);
  checks.push('Straight arrow draws from a button past its frame without clipping');

  const end = await page.locator('[data-arrow-point="end"]').boundingBox();
  const zoom = (await point({ x: 0, y: 0 })).zoom;
  const beforeEndpoint = await state();
  await drag({ x: end.x + end.width / 2, y: end.y + end.height / 2 }, { x: end.x + end.width / 2 + 36, y: end.y + end.height / 2 + 24 });
  await waitForCondition(page, async rev => (await window.laymori.getSnapshot()).document.revision > rev, beforeEndpoint.document.revision);
  const adjusted = (await state()).document.nodes.find(n => n.id === straight.id);
  close(endpoint(adjusted, 'start'), endpoint(straight, 'start'));
  close(endpoint(adjusted, 'end'), { x: endpoint(straight, 'end').x + 36 / zoom, y: endpoint(straight, 'end').y + 24 / zoom });
  const beforeUndo = await state();
  await page.keyboard.press('Control+z');
  await waitForCondition(page, async rev => (await window.laymori.getSnapshot()).document.revision > rev, beforeUndo.document.revision);
  close(endpoint((await state()).document.nodes.find(n => n.id === straight.id), 'end'), endpoint(straight, 'end'));
  checks.push('Endpoint dragging preserves the other endpoint and supports undo');

  const curve = await draw('c', { x: 510, y: 250 }, { x: 240, y: 300 }, 4);
  assert.equal(curve.type, 'curved-arrow'); close(endpoint(curve, 'end'), { x: 240, y: 300 });
  assert.ok((await page.locator(`[data-node-id="${curve.id}"] [data-arrow-path]`).getAttribute('d')).includes(' Q '));
  const handle = await page.locator('[data-arrow-point="control"]').boundingBox();
  const beforeCurve = await state();
  await drag({ x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 - 60 });
  await waitForCondition(page, async rev => (await window.laymori.getSnapshot()).document.revision > rev, beforeCurve.document.revision);
  const bent = (await state()).document.nodes.find(n => n.id === curve.id);
  close(endpoint(bent, 'start'), endpoint(curve, 'start')); close(endpoint(bent, 'end'), endpoint(curve, 'end'));
  assert.ok(endpoint(bent, 'control').y < endpoint(curve, 'control').y - 40);
  await page.getByRole('button', { name: '방향 뒤집기', exact: true }).click();
  await waitForCondition(page, async id => { const s = await window.laymori.getSnapshot(); return s.document.nodes.find(n => n.id === id).arrowEndX > 0.5; }, curve.id);
  close(endpoint((await state()).document.nodes.find(n => n.id === curve.id), 'end'), endpoint(bent, 'start'));
  checks.push('Reverse drawing, curve handle and direction reversal preserve endpoints');

  const note = await draw('n', { x: 430, y: 300 }, { x: 580, y: 370 }, 5);
  assert.equal(note.type, 'callout'); assert.equal(note.parentId, null);
  const text = '저장 조건\n필수 입력값을 모두 작성해야 저장할 수 있습니다. 저장에 실패하면 입력값을 유지하고 오류 메시지를 표시합니다.';
  await page.getByLabel('텍스트 내용', { exact: true }).fill(text);
  await page.getByLabel('요소 이름', { exact: true }).click();
  await waitForCondition(page, async ({ id, text }) => (await window.laymori.getSnapshot()).document.nodes.find(n => n.id === id).text === text, { id: note.id, text });
  const editedNote = (await state()).document.nodes.find(n => n.id === note.id);
  assert.ok(editedNote.height > note.height);
  assert.ok(await page.locator(`[data-node-id="${note.id}"] tspan`).count() > 3);
  await page.getByLabel('배경 색상 HEX', { exact: true }).fill('#FFF1C0');
  await page.getByLabel('배경 색상 HEX', { exact: true }).press('Enter');
  await waitForCondition(page, async id => (await window.laymori.getSnapshot()).document.nodes.find(n => n.id === id).fill === '#FFF1C0', note.id);
  await page.locator('.canvas').click({ position: { x: 20, y: 20 } });
  await choose([note.id]);
  await page.locator(`[data-node-id="${note.id}"] .node-hitbox`).dblclick();
  await page.getByLabel('텍스트 내용', { exact: true }).evaluate(el => { if (document.activeElement !== el) throw Error('Note double click did not focus editor'); });
  checks.push('Note text wraps, grows, changes color and opens on double click');

  await page.getByLabel('요소 이름', { exact: true }).click();
  await choose([straight.id, curve.id, note.id]);
  const svgFile = path.join(work, 'annotations.svg');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, svgFile);
  assert.equal(await page.evaluate(() => window.laymori.exportImage('svg', { scope: 'selection' })), true);
  const svg = await readFile(svgFile, 'utf8');
  assert.ok(svg.includes(' Q ')); assert.ok(svg.includes('<polygon')); assert.ok(svg.includes('저장 조건')); assert.ok(!svg.includes('>저장</tspan>'));
  const pngFile = path.join(work, 'annotations.png');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, pngFile);
  assert.equal(await page.evaluate(() => window.laymori.exportImage('png', { scope: 'selection' })), true);
  const png = await readFile(pngFile); assert.equal(png.toString('ascii', 1, 4), 'PNG'); assert.ok(png.length > 3000);
  checks.push('Selected annotations export to SVG and PNG including wrapped note text');

  const saveFile = path.join(work, 'annotations.laymori');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, saveFile);
  await page.evaluate(() => window.laymori.saveDocument(true));
  const saved = JSON.parse(await readFile(saveFile, 'utf8'));
  await openFile(saveFile);
  assert.deepEqual((await state()).document.nodes, saved.nodes);
  await choose([curve.id]);
  await page.getByRole('button', { name: '요소 잠금', exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-arrow-point]'));
  checks.push('Saved annotation geometry and text reopen intact; locked arrows hide edit handles');

  await page.getByRole('button', { name: '요소', exact: true }).click();
  assert.equal(await page.locator('.component-grid button').count(), 9);
  await choose([]); await page.getByRole('button', { name: '전체 보기 (1)', exact: true }).click();
  await page.screenshot({ path: path.join(work, 'editor.png') });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, screenshots: work }, null, 2));
} finally { await app.close(); }
