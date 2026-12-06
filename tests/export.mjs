import { waitForCondition } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(path.join(root, 'work'), { recursive: true });
const work = await mkdtemp(path.join(root, 'work', 'export-'));
const env = { ...process.env, LAYMORI_USER_DATA: path.join(work, 'user-data'), LAYMORI_MCP_PORT: String(49600 + process.pid % 200), LAYMORI_TEST_MODE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ executablePath: process.env.LAYMORI_TEST_EXE || electronPath, args: process.env.LAYMORI_TEST_EXE ? [] : [root], env });
const checks = [];
try {
  const page = await app.firstWindow(), errors = [];
  page.setDefaultTimeout(8000);
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('.canvas');
  const state = () => page.evaluate(() => window.laymori.getSnapshot());
  const initial = await state();
  const frame = initial.document.nodes.find(n => n.type === 'frame');
  const brand = initial.document.nodes.find(n => n.id === 'brand');
  const fixture = { ...initial.document, nodes: [...initial.document.nodes, { ...frame, id: 'other-frame', name: '다른 화면', x: 800 }, { ...brand, id: 'other-label', parentId: 'other-frame', text: 'DO_NOT_EXPORT' }] };
  const sourceFile = path.join(work, 'source.laymori'); await writeFile(sourceFile, JSON.stringify(fixture));
  const openFile = async file => {
    await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); }, file);
    await page.getByRole('button', { name: '열기 (Ctrl+O)', exact: true }).click();
    await waitForCondition(page, async file => (await window.laymori.getSnapshot()).filePath === file, file);
  };
  await openFile(sourceFile);
  const choose = async ids => {
    await page.evaluate(ids => window.laymori.select(ids), ids);
    await page.waitForFunction(ids => document.querySelectorAll('.layer-row.selected').length === ids.length, ids);
  };
  const saveTo = file => app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async (_window, options) => { globalThis.__exportDefaultName = options.defaultPath; return { canceled: false, filePath }; }; }, file);
  const readWhenReady = async file => {
    for (let i = 0; i < 200; i++) { try { return await readFile(file); } catch { await new Promise(resolve => setTimeout(resolve, 20)); } }
    throw Error('Export file not created: ' + file);
  };
  const menu = () => page.getByRole('button', { name: '내보내기', exact: true }).click();

  await choose(['frame-welcome']);
  const original = await state();
  const pngFile = path.join(work, 'screen.png'); await saveTo(pngFile);
  await menu(); await page.getByRole('button', { name: '선택 항목 범위', exact: true }).click();
  await page.getByRole('button', { name: 'PNG 이미지', exact: true }).click();
  const png = await readWhenReady(pngFile);
  assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [585, 1065]);
  assert.equal(await app.evaluate(() => globalThis.__exportDefaultName), '시작 화면.png');
  checks.push('One selected screen exports to PNG with its own bounds and filename');

  const svgFile = path.join(work, 'screen.svg'); await saveTo(svgFile);
  await menu(); await page.getByRole('button', { name: 'SVG 이미지', exact: true }).click();
  const svg = (await readWhenReady(svgFile)).toString();
  assert.ok(svg.includes('width="390" height="710"')); assert.ok(svg.includes('morrow')); assert.ok(!svg.includes('DO_NOT_EXPORT'));
  assert.deepEqual((await state()).document, original.document);
  checks.push('Screen SVG excludes other screens and does not change the source');

  const screenDesign = path.join(work, 'screen.laymori'); await saveTo(screenDesign);
  await menu(); await page.getByRole('button', { name: /선택 항목 별도 저장/ }).click();
  const savedFrame = JSON.parse((await readWhenReady(screenDesign)).toString());
  assert.equal(savedFrame.nodes.length, 12); assert.equal(savedFrame.nodes[0].x, 0); assert.equal(savedFrame.nodes[0].y, 0);
  assert.notEqual(savedFrame.id, initial.document.id);
  checks.push('A selected screen saves as a separate editable Laymori document with its children');

  await choose(['headline', 'description']);
  const moduleFile = path.join(work, 'module.laymori'); await saveTo(moduleFile);
  const beforeModule = await state();
  await menu(); await page.getByRole('button', { name: /선택 항목 별도 저장/ }).click();
  const module = JSON.parse((await readWhenReady(moduleFile)).toString());
  assert.equal(module.nodes.length, 2); assert.ok(module.nodes.every(n => n.parentId === null));
  assert.deepEqual(module.nodes.map(n => [n.x, n.y]), [[0, 0], [0, 100]]);
  const afterModule = await state(); assert.deepEqual(afterModule, beforeModule);
  checks.push('A multi-element module saves independently while preserving source path, dirty state and history');

  await openFile(moduleFile);
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.length === 2));
  await page.evaluate(async () => { const s = await window.laymori.getSnapshot(); await window.laymori.edit({ expectedRevision: s.document.revision, label: 'Edit standalone module', operations: [{ op: 'update', id: s.document.nodes[0].id, patch: { text: '별도 모듈 편집 성공' } }] }); });
  assert.equal((await state()).document.nodes[0].text, '별도 모듈 편집 성공');
  await openFile(sourceFile);
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.length === 14));
  checks.push('The saved module reopens and remains fully editable');

  await menu(); await page.getByRole('button', { name: '내보낼 영역 지정', exact: true }).click();
  const points = await page.evaluate(() => { const m = document.querySelector('.canvas g[data-node-id="frame-welcome"]').getScreenCTM(); return { start: { x: m.a * 20 + m.e, y: m.d * 80 + m.f }, end: { x: m.a * 370 + m.e, y: m.d * 340 + m.f } }; });
  const beforeCrop = await state();
  await page.mouse.move(points.start.x, points.start.y); await page.mouse.down();
  await page.mouse.move(points.end.x, points.end.y, { steps: 5 }); await page.mouse.up();
  await page.waitForSelector('[data-testid="export-area"]');
  await page.waitForSelector('.export-menu');
  await page.screenshot({ path: path.join(work, 'area-export.png') });
  const cropPng = path.join(work, 'crop.png'); await saveTo(cropPng);
  await page.getByRole('button', { name: 'PNG 이미지', exact: true }).click();
  const cropBytes = await readWhenReady(cropPng);
  assert.deepEqual([cropBytes.readUInt32BE(16), cropBytes.readUInt32BE(20)], [525, 390]);
  assert.deepEqual(await state(), beforeCrop);
  checks.push('Drawing a custom region crops the PNG to that region without editing the document');

  const cropSvg = path.join(work, 'crop.svg'); await saveTo(cropSvg);
  await menu(); await page.getByRole('button', { name: 'SVG 이미지', exact: true }).click();
  const cropText = (await readWhenReady(cropSvg)).toString();
  assert.ok(cropText.includes('viewBox="140 170 350 260"'));
  assert.ok(cropText.includes('a little')); assert.ok(!cropText.includes('morrow')); assert.ok(!cropText.includes('DO_NOT_EXPORT'));
  checks.push('Region SVG uses the exact crop viewBox and omits fully outside content');

  await choose(['frame-welcome']); await saveTo(sourceFile);
  await menu(); await page.getByRole('button', { name: /선택 항목 별도 저장/ }).click();
  await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('원본 문서를 보존'));
  assert.equal(JSON.parse((await readFile(sourceFile)).toString()).nodes.length, 14);
  checks.push('Saving a subset over the currently open source is rejected');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, work }, null, 2));
} catch (error) {
  await app.windows()[0]?.screenshot({ path: path.join(work, 'failure.png') }).catch(() => {});
  console.error('EXPORT FAILED', error, work); process.exitCode = 1;
} finally { await app.close(); }
