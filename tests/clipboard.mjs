import { waitForCondition } from './helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from 'playwright';
import electronPath from 'electron';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await mkdir(path.join(root, 'work'), { recursive: true });
const work = await mkdtemp(path.join(root, 'work', 'clipboard-'));
const env = { ...process.env, LAYMORI_USER_DATA: path.join(work, 'user-data'), LAYMORI_MCP_PORT: String(49900 + process.pid % 80), LAYMORI_TEST_MODE: '1' };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({ executablePath: process.env.LAYMORI_TEST_EXE || electronPath, args: process.env.LAYMORI_TEST_EXE ? [] : [root], env });
const checks = [];
let clipboardSaved = false;
try {
  const page = await app.firstWindow(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.waitForSelector('.canvas');
  // Keep clipboard data in the Electron process and restore it after the check.
  await app.evaluate(async ({ clipboard, ClipboardItem }) => {
    const saved = [];
    for (const item of await clipboard.read()) {
      const entries = [];
      for (const type of item.types) { try { entries.push([type, await item.getType(type)]); } catch {} }
      if (entries.length) saved.push(new ClipboardItem(Object.fromEntries(entries)));
    }
    globalThis.__laymoriTestClipboard = saved;
  }); clipboardSaved = true;
  const state = () => page.evaluate(() => window.laymori.getSnapshot());
  const countIs = count => waitForCondition(page, async count => window.laymori.getSnapshot().then(s => s.document.nodes.length === count), count);
  const choose = async ids => {
    await page.evaluate(ids => window.laymori.select(ids), ids);
    await page.waitForFunction(ids => document.querySelectorAll('.layer-row.selected').length === ids.length, ids);
  };
  const initial = await state();
  const original = initial.document.nodes.find(n => n.id === 'start-button');
  await choose(['start-button']);
  await page.keyboard.press('Control+c'); await page.keyboard.press('Control+v');
  await countIs(13);
  const first = await state(), firstCopy = first.document.nodes.find(n => n.id === first.selection[0]);
  assert.equal(firstCopy.parentId, original.parentId);
  assert.equal(firstCopy.x, original.x + 24); assert.equal(firstCopy.y, original.y + 24);
  assert.equal(firstCopy.text, original.text);
  assert.notEqual(firstCopy.id, original.id);
  checks.push('Ctrl+C followed immediately by Ctrl+V copies an editable element with a new ID');

  await page.keyboard.press('Control+v'); await countIs(14);
  const second = await state(), secondCopy = second.document.nodes.find(n => n.id === second.selection[0]);
  assert.equal(secondCopy.x, original.x + 48); assert.equal(secondCopy.y, original.y + 48);
  checks.push('Repeated pastes keep their parent and use increasing offsets');
  await page.keyboard.press('Control+z'); await countIs(13);
  await page.keyboard.press('Control+Shift+z'); await countIs(14);
  checks.push('Paste participates in Ctrl+Z and redo as one operation');

  await choose(['headline', 'description']);
  await page.keyboard.press('Control+c'); await page.keyboard.press('Control+v'); await countIs(16);
  const multi = await state(); assert.equal(multi.selection.length, 2);
  const pair = multi.selection.map(id => multi.document.nodes.find(n => n.id === id));
  assert.equal(pair[1].y - pair[0].y, 100);
  await page.keyboard.press('Control+z'); await countIs(14);
  await page.keyboard.press('Control+Shift+z'); await countIs(16);
  checks.push('Multi-selection keeps its relative spacing and pastes as a single undo step');

  await choose(['frame-welcome']); await page.keyboard.press('Control+c'); await page.keyboard.press('Control+v'); await countIs(32);
  const framed = await state(), pastedFrameId = framed.selection[0];
  assert.equal(framed.document.nodes.find(n => n.id === pastedFrameId).type, 'frame');
  assert.equal(framed.document.nodes.filter(n => n.parentId === pastedFrameId).length, 15);
  checks.push('A whole frame copies together with its children');

  await page.keyboard.press('Control+c');
  await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false }); });
  await page.getByRole('button', { name: '새 디자인', exact: true }).click(); await countIs(0);
  await page.keyboard.press('Control+v'); await countIs(16);
  const cross = await state();
  assert.ok(cross.document.nodes.filter(n => n.type !== 'frame').every(n => cross.document.nodes.some(p => p.id === n.parentId)));
  checks.push('Clipboard contents survive switching to a new document');

  const sourceButton = cross.document.nodes.find(n => n.type === 'button');
  await choose([sourceButton.id]); await page.keyboard.press('Control+c');
  await page.evaluate(async () => {
    const s = await window.laymori.getSnapshot(); const frame = s.document.nodes.find(n => n.type === 'frame');
    await window.laymori.edit({ expectedRevision: s.document.revision, label: 'Paste destination', operations: [{ op: 'add', node: { ...frame, id: 'paste-destination', name: '붙여넣기 대상', x: 1000, y: 1000 } }] });
  }); await countIs(17);
  await choose(['paste-destination']); await page.keyboard.press('Control+v'); await countIs(18);
  const inside = await state(), insideCopy = inside.document.nodes.find(n => n.id === inside.selection[0]);
  assert.equal(insideCopy.parentId, 'paste-destination'); assert.equal(insideCopy.x, 24); assert.equal(insideCopy.y, 24);
  await page.keyboard.press('Control+v'); await countIs(19);
  const insideAgain = await state(), another = insideAgain.document.nodes.find(n => n.id === insideAgain.selection[0]);
  assert.equal(another.parentId, 'paste-destination'); assert.equal(another.x, 48); assert.equal(another.y, 48);
  checks.push('Selecting another frame makes it the destination, including repeated pastes');

  const input = page.getByLabel('텍스트 내용', { exact: true });
  await input.focus(); await page.keyboard.press('Control+a'); await page.keyboard.press('Control+c');
  await waitForCondition(page, async text => window.laymori.getSnapshot().then(() => document.querySelector('[aria-label="텍스트 내용"]').value === text), another.text);
  const nativeText = await app.evaluate(async ({ clipboard }) => clipboard.readText());
  assert.equal(nativeText, another.text);
  await app.evaluate(async ({ clipboard }) => { await clipboard.writeText('일반 텍스트 붙여넣기'); });
  await page.keyboard.press('Control+v');
  assert.equal(await input.inputValue(), '일반 텍스트 붙여넣기');
  assert.equal((await state()).document.nodes.length, 19);
  checks.push('Ctrl+C/V inside a text field uses the native text clipboard without duplicating elements');
  await input.blur();
  await waitForCondition(page, async () => window.laymori.getSnapshot().then(s => s.document.nodes.some(n => n.text === '일반 텍스트 붙여넣기')));
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => document.querySelector('[role="status"]')?.textContent.includes('붙여넣을 Laymori'));
  assert.equal((await state()).document.nodes.length, 19);
  checks.push('Unrelated clipboard text does not create invalid design elements');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks, work }, null, 2));
} catch (error) {
  await app.windows()[0]?.screenshot({ path: path.join(work, 'failure.png') }).catch(() => {});
  console.error('CLIPBOARD FAILED', error, work); process.exitCode = 1;
} finally {
  if (clipboardSaved) await app.evaluate(async ({ clipboard }) => { const saved = globalThis.__laymoriTestClipboard; if (saved?.length) await clipboard.write(saved); else clipboard.clear(); }).catch(() => {});
  await app.close();
}
