import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, Menu, nativeImage } from 'electron';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { DocumentStore } from './store';
import { LocalMcp } from './mcp';
import { createNode, validateDocument, type McpStatus } from '../src/shared/model';
import { starterDocument } from '../src/shared/starter';
import { documentSvg } from '../src/shared/svg';
import { copyFragment, planPaste, validateFragment } from '../src/shared/clipboard';
import { exportOptionsSchema, imageExport, selectionDocument } from '../src/shared/export';

app.setName('Laymori');
app.setPath('userData', process.env.LAYMORI_USER_DATA ? path.resolve(process.env.LAYMORI_USER_DATA) : path.join(app.getPath('appData'), 'Laymori'));
const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
let window: BrowserWindow | null = null;
let store: DocumentStore;
let mcp: LocalMcp;
let fileBusy = false;
let recoveryTimer: NodeJS.Timeout | undefined;
let recoveryQueue = Promise.resolve();
let closing = false;
let allowClose = false;
const recoveryPath = () => path.join(app.getPath('userData'), 'recovery.json');
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');
let settings = { token: '', mcpEnabled: true };
const fragmentMime = 'web application/x-laymori-design+json';
let clipboardQueue: Promise<unknown> = Promise.resolve();
let lastPaste: { fragmentId: string; documentId: string; targetId: string | null; count: number; selectedIds: string[] } | null = null;

function queueClipboard<T>(action: () => Promise<T>): Promise<T> {
  const result = clipboardQueue.then(action, action);
  clipboardQueue = result.catch(() => {});
  return result;
}

async function atomicWrite(filePath: string, contents: string | Buffer) {
  const temp = `${filePath}.${randomBytes(5).toString('hex')}.tmp`;
  await writeFile(temp, contents);
  await rename(temp, filePath);
}

function persistRecovery() {
  const snapshot = store.snapshot();
  recoveryQueue = recoveryQueue.then(() => atomicWrite(recoveryPath(), JSON.stringify({ document: snapshot.document, filePath: snapshot.filePath, dirty: snapshot.dirty }))).catch(error => console.error('Recovery save failed:', error.message));
  return recoveryQueue;
}

async function renderPng(nodeId?: string): Promise<Buffer> {
  return renderSvgPng(documentSvg(store.snapshot().document, nodeId));
}

async function renderSvgPng({ svg, bounds }: ReturnType<typeof documentSvg>): Promise<Buffer> {
  const scale = Math.min(1.5, 1600 / Math.max(bounds.width, bounds.height));
  const width = Math.max(1, Math.ceil(bounds.width * scale)), height = Math.max(1, Math.ceil(bounds.height * scale));
  const preview = new BrowserWindow({ show: false, width, height, useContentSize: true, backgroundColor: '#FFFFFF', webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  try {
    const html = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'self'"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:white}svg{display:block;width:100%;height:100%}</style></head><body>${svg}</body></html>`;
    await preview.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await preview.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))');
    return (await preview.webContents.capturePage()).resize({ width, height }).toPNG();
  } finally { preview.destroy(); }
}

async function saveDocument(saveAs = false) {
  if (fileBusy) throw new Error('파일 작업이 진행 중입니다.');
  fileBusy = true;
  try {
    const snapshot = store.snapshot();
    let target = saveAs ? null : snapshot.filePath;
    if (!target) {
      const choice = await dialog.showSaveDialog(window!, { title: '디자인 저장', defaultPath: `${snapshot.document.name.replace(/[<>:"/\\|?*]/g, '_')}.laymori`, filters: [{ name: 'Laymori 디자인', extensions: ['laymori'] }] });
      if (choice.canceled || !choice.filePath) return null;
      target = choice.filePath.endsWith('.laymori') ? choice.filePath : `${choice.filePath}.laymori`;
    }
    await atomicWrite(target, JSON.stringify(snapshot.document, null, 2));
    store.markSaved(target, snapshot.document);
    await persistRecovery();
    return store.snapshot();
  } finally { fileBusy = false; }
}

async function discardOrSave(): Promise<boolean> {
  if (!store.snapshot().dirty) return true;
  const answer = await dialog.showMessageBox(window!, { type: 'question', title: '변경 사항 저장', message: '변경한 디자인을 저장할까요?', detail: '저장하지 않은 변경 사항이 있습니다.', buttons: ['저장', '저장하지 않음', '취소'], defaultId: 0, cancelId: 2 });
  if (answer.response === 2) return false;
  if (answer.response === 0) return !!(await saveDocument());
  return true;
}

function registerIPC() {
  const handle = (name: string, action: (...args: any[]) => any) => ipcMain.handle(name, (event, ...args) => {
    const url = event.senderFrame?.url ?? '';
    const trusted = window && event.sender === window.webContents && (process.env.LAYMORI_DEV_URL ? url.startsWith(`${process.env.LAYMORI_DEV_URL}/`) : url.startsWith('file:'));
    if (!trusted) throw new Error('Untrusted editor');
    return action(...args);
  });
  handle('laymori:snapshot', () => store.snapshot());
  handle('laymori:edit', request => store.edit(request));
  handle('laymori:select', ids => store.select(ids));
  handle('laymori:undo', () => store.undo());
  handle('laymori:redo', () => store.redo());
  handle('laymori:new', async () => {
    if (fileBusy || !(await discardOrSave())) return store.snapshot();
    store.load({ ...starterDocument(), name: '새로운 디자인', nodes: [] }); await persistRecovery(); return store.snapshot();
  });
  handle('laymori:open', async () => {
    if (fileBusy || !(await discardOrSave())) return null;
    const choice = await dialog.showOpenDialog(window!, { title: '디자인 열기', filters: [{ name: 'Laymori 디자인', extensions: ['laymori', 'json'] }], properties: ['openFile'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const contents = await readFile(choice.filePaths[0], 'utf8');
    if (contents.length > 32_000_000) throw new Error('문서 크기 제한(32MB)을 초과했습니다.');
    const document = validateDocument(JSON.parse(contents));
    store.load(document, choice.filePaths[0]); await persistRecovery(); return store.snapshot();
  });
  handle('laymori:save', (saveAs: boolean) => saveDocument(saveAs === true));
  handle('laymori:export', async (format: string, options: unknown) => {
    if (format !== 'svg' && format !== 'png') throw new Error('잘못된 형식입니다.');
    const request = exportOptionsSchema.parse(options ?? { scope: 'document' });
    const snapshot = store.snapshot();
    const rendered = imageExport(snapshot.document, snapshot.selection, request);
    const name = request.scope === 'selection' && snapshot.selection.length === 1 ? snapshot.document.nodes.find(n => n.id === snapshot.selection[0])!.name : `${snapshot.document.name}${request.scope === 'document' ? '' : request.scope === 'selection' ? ' - 선택 항목' : ' - 지정 영역'}`;
    const choice = await dialog.showSaveDialog(window!, { title: `${format.toUpperCase()} 내보내기`, defaultPath: `${name.replace(/[<>:"/\\|?*]/g, '_')}.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
    if (choice.canceled || !choice.filePath) return false;
    const content = format === 'svg' ? rendered.svg : await renderSvgPng(rendered);
    const filePath = choice.filePath.toLowerCase().endsWith(`.${format}`) ? choice.filePath : `${choice.filePath}.${format}`;
    await atomicWrite(filePath, content); return true;
  });
  handle('laymori:save-selection', async () => {
    if (fileBusy) throw new Error('파일 작업이 진행 중입니다.');
    fileBusy = true;
    try {
      const snapshot = store.snapshot();
      const document = selectionDocument(snapshot.document, snapshot.selection);
      const choice = await dialog.showSaveDialog(window!, { title: '선택 항목을 별도 디자인으로 저장', defaultPath: `${document.name.replace(/[<>:"/\\|?*]/g, '_')}.laymori`, filters: [{ name: 'Laymori 디자인', extensions: ['laymori'] }] });
      if (choice.canceled || !choice.filePath) return false;
      const filePath = choice.filePath.toLowerCase().endsWith('.laymori') ? choice.filePath : `${choice.filePath}.laymori`;
      if (snapshot.filePath && path.resolve(filePath).toLowerCase() === path.resolve(snapshot.filePath).toLowerCase()) throw new Error('원본 문서를 보존하려면 다른 파일 이름을 선택해 주세요.');
      await atomicWrite(filePath, JSON.stringify(document, null, 2));
      return true;
    } finally { fileBusy = false; }
  });
  handle('laymori:import-image', async () => {
    const choice = await dialog.showOpenDialog(window!, { title: '이미지 가져오기', filters: [{ name: '이미지', extensions: ['png', 'jpg', 'jpeg', 'webp'] }], properties: ['openFile'] });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const bytes = await readFile(choice.filePaths[0]);
    if (bytes.length > 8_000_000) throw new Error('이미지는 8MB 이하만 가져올 수 있습니다.');
    const image = nativeImage.createFromBuffer(bytes);
    if (image.isEmpty()) throw new Error('지원하지 않는 이미지입니다.');
    const png = image.resize({ width: Math.min(1600, image.getSize().width) }).toPNG();
    const size = nativeImage.createFromBuffer(png).getSize();
    const scale = Math.min(1, 400 / Math.max(size.width, size.height));
    return createNode('image', { name: path.basename(choice.filePaths[0]), width: Math.max(1, size.width * scale), height: Math.max(1, size.height * scale), imageData: `data:image/png;base64,${png.toString('base64')}` });
  });
  handle('laymori:mcp-status', () => mcp.getStatus());
  handle('laymori:mcp-enabled', async (enabled: boolean) => {
    if (typeof enabled !== 'boolean') throw new Error('잘못된 설정입니다.');
    settings.mcpEnabled = enabled;
    await atomicWrite(settingsPath(), JSON.stringify(settings));
    return enabled ? mcp.start() : mcp.stop();
  });
  handle('laymori:copy', (text: string) => { if (typeof text !== 'string' || text.length > 100000) throw new Error('잘못된 텍스트입니다.'); return clipboard.writeText(text); });
  handle('laymori:copy-selection', () => {
    const { document, selection } = store.snapshot();
    const fragment = copyFragment(document, selection);
    if (!fragment) return 0;
    return queueClipboard(async () => {
      const json = JSON.stringify(fragment);
      if (Buffer.byteLength(json, 'utf8') > 32_000_000) throw new Error('복사할 데이터가 너무 큽니다.');
      const text = fragment.roots.map(root => { const n = fragment.nodes.find(n => n.id === root.id)!; return n.text || n.name; }).join('\n').slice(0, 100000);
      await clipboard.write([new ClipboardItem({ [fragmentMime]: json, 'text/plain': text })]);
      lastPaste = null;
      return fragment.roots.length;
    });
  });
  handle('laymori:paste-selection', () => queueClipboard(async () => {
    const items = await clipboard.read();
    const item = items.find(item => item.types.includes(fragmentMime));
    if (!item) return null;
    const blob = await item.getType(fragmentMime);
    if (blob.size > 32_000_000) throw new Error('복사한 데이터가 너무 큽니다.');
    const fragment = validateFragment(JSON.parse(await blob.text()));
    // Read the live document after the async clipboard operation to avoid stale edits.
    const { document, selection } = store.snapshot();
    const chosen = selection.length === 1 ? document.nodes.find(n => n.id === selection[0] && n.type === 'frame') : undefined;
    const isPreviousPaste = lastPaste?.fragmentId === fragment.id && lastPaste.documentId === document.id && selection.length === lastPaste.selectedIds.length && selection.every(id => lastPaste!.selectedIds.includes(id));
    const canTargetFrame = fragment.roots.every(r => fragment.nodes.find(n => n.id === r.id)?.type !== 'frame');
    const targetId = isPreviousPaste ? lastPaste!.targetId : canTargetFrame ? chosen?.id ?? null : null;
    const sameTarget = lastPaste?.fragmentId === fragment.id && lastPaste.documentId === document.id && lastPaste.targetId === targetId;
    const count = sameTarget ? lastPaste!.count + 1 : 1;
    const plan = planPaste(fragment, document, targetId ? [targetId] : [], 24 * count);
    store.edit({ expectedRevision: document.revision, label: '요소 붙여넣기', operations: plan.operations });
    store.select(plan.selectedIds);
    lastPaste = { fragmentId: fragment.id, documentId: document.id, targetId, count, selectedIds: plan.selectedIds };
    return store.snapshot();
  }));
}

app.on('second-instance', () => { if (window) { if (window.isMinimized()) window.restore(); window.show(); window.focus(); } });

if (singleInstance) void app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  await mkdir(app.getPath('userData'), { recursive: true });
  try {
    const value = JSON.parse(await readFile(settingsPath(), 'utf8'));
    if (typeof value.token === 'string' && /^[a-f0-9]{64}$/.test(value.token)) settings.token = value.token;
    settings.mcpEnabled = value.mcpEnabled !== false;
  } catch { /* First launch. */ }
  if (!settings.token) settings.token = randomBytes(32).toString('hex');
  await atomicWrite(settingsPath(), JSON.stringify(settings));
  store = new DocumentStore();
  try {
    const recovery = JSON.parse(await readFile(recoveryPath(), 'utf8'));
    store.load(recovery.document, typeof recovery.filePath === 'string' ? recovery.filePath : null, recovery.dirty === true);
  } catch { /* Invalid recovery never replaces the starter document. */ }
  window = new BrowserWindow({ width: 1500, height: 980, minWidth: 1080, minHeight: 720, show: false, backgroundColor: '#F5F6FA', title: 'Laymori', titleBarStyle: 'hidden', titleBarOverlay: { color: '#171923', symbolColor: '#D8DBE8', height: 51 }, webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
  mcp = new LocalMcp(store, settings.token, renderPng, (status: McpStatus) => { if (window && !window.isDestroyed()) window.webContents.send('laymori:mcp-status-changed', status); }, Number(process.env.LAYMORI_MCP_PORT ?? 47831));
  store.on('change', snapshot => {
    if (window && !window.isDestroyed()) window.webContents.send('laymori:changed', snapshot);
    clearTimeout(recoveryTimer);
    recoveryTimer = setTimeout(() => { void persistRecovery(); }, 600);
  });
  registerIPC();
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => { if (url !== window?.webContents.getURL()) event.preventDefault(); });
  window.on('close', event => {
    if (allowClose) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    void (async () => {
      try {
        if (process.env.LAYMORI_TEST_MODE !== '1' && !(await discardOrSave())) return;
        clearTimeout(recoveryTimer); await persistRecovery(); await mcp.stop(); allowClose = true; window?.close();
      } finally { closing = false; }
    })().catch(error => dialog.showErrorBox('종료 오류', String(error)));
  });
  window.on('closed', () => { window = null; });
  window.once('ready-to-show', () => window?.show());
  if (process.env.LAYMORI_DEV_URL) await window.loadURL(process.env.LAYMORI_DEV_URL);
  else await window.loadFile(path.join(__dirname, '../dist/index.html'));
  if (settings.mcpEnabled) await mcp.start();
});

app.on('window-all-closed', () => app.quit());
