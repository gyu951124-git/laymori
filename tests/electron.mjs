import { waitForCondition } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron as electron } from 'playwright';
import electronPath from 'electron';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(path.join(root, 'work'), { recursive: true });
const work = await mkdtemp(path.join(root, 'work', 'e2e-'));
const savedPath = path.join(work, 'roundtrip.laymori');
const port = String(49000 + process.pid % 500);
const env = { ...process.env, LAYMORI_USER_DATA: path.join(work, 'user-data'), LAYMORI_MCP_PORT: port, LAYMORI_TEST_MODE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const launch = () => electron.launch({ executablePath: process.env.LAYMORI_TEST_EXE || electronPath, args: process.env.LAYMORI_TEST_EXE ? [] : [root], env });
let app;
let client;
const errors = [];
const remoteRequests = [];
const checks = [];
try {
  app = await launch();
  const page = await app.firstWindow();
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (/^https?:/.test(request.url())) remoteRequests.push(request.url()); });
  await page.waitForSelector('.canvas');
  await waitForCondition(page, async () => window.laymori.getMcpStatus().then(s => s.running));
  await page.screenshot({ path: path.join(work, '01-editor.png') });
  const state = () => page.evaluate(() => window.laymori.getSnapshot());
  const initial = await state();
  assert.equal(await page.title(), 'Laymori — Local design studio');
  assert.ok((await page.locator('.brand strong').innerText()).includes('Laymori'));
  assert.equal(initial.document.format, 'laymori');
  assert.equal(initial.document.nodes.length, 12);
  checks.push('Electron production renderer and starter document loaded');

  await page.locator('[data-layer-id="start-button"]').click();
  await page.getByLabel('배경 색상 HEX', { exact: true }).fill('#2266DD');
  await page.getByLabel('배경 색상 HEX', { exact: true }).press('Enter');
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'start-button').fill === '#2266DD'));
  await page.waitForFunction(() => document.querySelector('[aria-label="배경 색상 HEX"]').value === '#2266DD');
  checks.push('Human property editing updates the canonical document');

  const beforeMove = (await state()).document.nodes.find(n => n.id === 'start-button');
  const box = await page.locator('.canvas [data-node-id="start-button"]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 24, box.y + box.height / 2 + 12, { steps: 5 }); await page.mouse.up();
  await waitForCondition(page, async x => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'start-button').x > x), beforeMove.x);
  checks.push('Canvas dragging commits a real document change');

  await page.getByRole('button', { name: '실행 취소 (Ctrl+Z)', exact: true }).click();
  await waitForCondition(page, async x => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'start-button').x === x), beforeMove.x);
  await page.getByRole('button', { name: '다시 실행 (Ctrl+Shift+Z)', exact: true }).click();
  await waitForCondition(page, async x => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'start-button').x > x), beforeMove.x);
  checks.push('Human undo and redo restore geometry');

  const beforeResize = (await state()).document.nodes.find(n => n.id === 'start-button');
  const handle = await page.locator('[data-handle="se"]').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down(); await page.mouse.move(handle.x + handle.width / 2 + 14, handle.y + handle.height / 2 + 10, { steps: 4 }); await page.mouse.up();
  await waitForCondition(page, async width => window.laymori.getSnapshot().then(s => s.document.nodes.find(n => n.id === 'start-button').width > width), beforeResize.width);
  checks.push('Canvas resize handles update element dimensions');

  const status = await page.evaluate(() => window.laymori.getMcpStatus());
  client = new Client({ name: 'laymori-electron-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(status.url), { requestInit: { headers: { Authorization: `Bearer ${status.token}` } } }));

  const draftRevision = (await state()).document.revision;
  await page.getByLabel('텍스트 내용', { exact: true }).fill('사람이 입력 중인 초안');
  const interleaved = await client.callTool({ name: 'apply_changes', arguments: { expectedRevision: draftRevision, label: 'AI가 다른 레이어 이름 정리', operations: [{ op: 'update', id: 'headline', patch: { name: 'AI가 정리한 제목' } }] } });
  assert.ok(!interleaved.isError);
  await page.waitForFunction(() => document.querySelector('[data-layer-id="headline"]').textContent.includes('AI가 정리한 제목'));
  assert.equal(await page.getByLabel('텍스트 내용', { exact: true }).inputValue(), '사람이 입력 중인 초안');
  await page.getByLabel('텍스트 내용', { exact: true }).fill(initial.document.nodes.find(n => n.id === 'start-button').text);
  await page.getByLabel('텍스트 내용', { exact: true }).blur();
  checks.push('An incoming AI edit preserves the human text draft');

  const revision = (await state()).document.revision;
  const changed = await client.callTool({ name: 'apply_changes', arguments: { expectedRevision: revision, label: 'AI 테스트: 버튼과 제목 수정', operations: [
    { op: 'update', id: 'start-button', patch: { text: 'AI와 함께 시작하기', fill: '#7160D8' } },
    { op: 'update', id: 'headline', patch: { text: '내 컴퓨터에서 만드는\n새로운 가능성' } },
  ] } });
  assert.ok(!changed.isError);
  await page.waitForFunction(() => document.querySelector('[data-node-id="start-button"]').textContent.includes('AI와 함께'));
  assert.equal((await state()).activity[0].actor, 'ai');
  checks.push('Real MCP HTTP edits are immediately visible in Electron');

  const preview = await client.callTool({ name: 'render_preview', arguments: { nodeId: 'frame-welcome' } });
  assert.ok(!preview.isError, JSON.stringify(preview));
  assert.equal(preview.content[0].type, 'image');
  const png = Buffer.from(preview.content[0].data, 'base64');
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.ok(png.length > 15000);
  await writeFile(path.join(work, '02-ai-preview.png'), png);
  checks.push('MCP renders a genuine PNG preview of the document');

  await page.getByRole('button', { name: '실행 취소 (Ctrl+Z)', exact: true }).click();
  const undone = await state();
  assert.equal(undone.document.nodes.find(n => n.id === 'headline').text, initial.document.nodes.find(n => n.id === 'headline').text);
  assert.equal(undone.document.nodes.find(n => n.id === 'start-button').text, initial.document.nodes.find(n => n.id === 'start-button').text);
  await page.getByRole('button', { name: '다시 실행 (Ctrl+Shift+Z)', exact: true }).click();
  checks.push('AI multi-element changes share one human undo/redo step');

  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, savedPath);
  await page.getByRole('button', { name: '저장', exact: true }).click();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => !s.dirty && !!s.filePath));
  const saved = JSON.parse(await readFile(savedPath, 'utf8'));
  assert.equal(saved.nodes.find(n => n.id === 'start-button').text, 'AI와 함께 시작하기');
  await page.getByRole('button', { name: '새 디자인', exact: true }).click();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.length === 0));
  await app.evaluate(({ dialog }, filePath) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [filePath] }); }, savedPath);
  await page.getByRole('button', { name: '열기 (Ctrl+O)', exact: true }).click();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.some(n => n.text === 'AI와 함께 시작하기')));
  checks.push('Native save/new/open round-trip preserves editable design data');

  const exportPath = path.join(work, 'export.svg');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, exportPath);
  await page.getByRole('button', { name: '내보내기', exact: true }).click();
  await page.getByRole('button', { name: 'SVG 이미지', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('SVG'));
  assert.ok((await readFile(exportPath, 'utf8')).startsWith('<svg'));
  checks.push('SVG export writes the rendered design');

  const pngPath = path.join(work, 'export.png');
  await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async () => ({ canceled: false, filePath }); }, pngPath);
  await page.getByRole('button', { name: '내보내기', exact: true }).click();
  await page.getByRole('button', { name: 'PNG 이미지', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('PNG'));
  assert.equal((await readFile(pngPath)).subarray(1, 4).toString(), 'PNG');
  checks.push('PNG export writes a genuine raster image');

  await page.getByRole('button', { name: /MCP 실행 중/ }).click();
  await page.getByRole('button', { name: 'Codex', exact: true }).click();
  assert.ok((await page.locator('.config-code').textContent()).includes('bearer_token_env_var'));
  assert.ok((await page.locator('.config-code').textContent()).includes('[mcp_servers.laymori]'));
  assert.ok((await page.locator('.config-code').textContent()).includes('LAYMORI_MCP_TOKEN'));
  await page.screenshot({ path: path.join(work, '03-connection.png') });
  await page.getByRole('button', { name: '설정 닫기' }).click();
  await page.screenshot({ path: path.join(work, '04-edited.png') });
  checks.push('AI connection settings and config examples render correctly');

  assert.deepEqual(errors, []);
  assert.deepEqual(remoteRequests, []);
  checks.push('No renderer errors or outgoing HTTP requests');
  await client.close(); client = null;
  await app.close(); app = null;
  await assert.rejects(() => fetch(status.url));
  checks.push('MCP server is unreachable after the app exits');

  app = await launch();
  const restoredPage = await app.firstWindow();
  await restoredPage.waitForSelector('.canvas');
  const restored = await restoredPage.evaluate(() => window.laymori.getSnapshot());
  assert.equal(restored.document.nodes.find(n => n.id === 'start-button').text, 'AI와 함께 시작하기');
  assert.equal(restored.dirty, false);
  checks.push('Last document is restored after restarting the app');
  await app.close(); app = null;
  await writeFile(path.join(work, 'report.json'), JSON.stringify({ checks, errors, remoteRequests, work }, null, 2));
  console.log(JSON.stringify({ checks, work }, null, 2));
} catch (error) {
  if (app) { const windows = app.windows(); if (windows[0]) await windows[0].screenshot({ path: path.join(work, 'failure.png') }).catch(() => {}); }
  console.error('E2E FAILED:', error, '\nArtifacts:', work);
  process.exitCode = 1;
} finally {
  if (client) await client.close().catch(() => {});
  if (app) await app.close().catch(() => {});
}
