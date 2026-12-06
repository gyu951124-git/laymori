import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { AlignCenter, AlignLeft, AlignRight, ArrowDownToLine, ArrowUpRight, ArrowRight, Spline, StickyNote, Check, ClipboardPaste, ChevronDown, ChevronRight, Circle, Copy, Eye, EyeOff, FilePlus2, FolderOpen, Frame, Hand, ImagePlus, Layers, LockKeyhole, Maximize, Minus, MousePointer2, PanelLeftClose, Plus, Redo2, Search, Settings2, ShieldCheck, Sparkles, Square, Trash2, Type, Undo2, UnlockKeyhole, Unplug, X, Zap } from 'lucide-react';
import { createNode, worldPosition, type DesignNode, type McpStatus, type Operation, type Snapshot } from './shared/model';
import { boundsFor } from './shared/svg';
import { NodeView } from './NodeView';
import { nodesInSelectionBox, selectionBox, type SelectionBox } from './shared/selection';
import { arrowFromPoints, arrowGeometry, fitCallout, hasText, isAnnotation, isArrow } from './shared/annotations';

type Tool = 'select' | 'hand' | 'export-area' | DesignNode['type'];
type Camera = { x: number; y: number; zoom: number };
type Drag = {
  mode: 'move' | 'resize' | 'pan' | 'create' | 'marquee' | 'export-area' | 'arrow-point'; startX: number; startY: number; revision: number;
  nodes: DesignNode[]; camera: Camera; corner?: string; created?: DesignNode;
  marqueeStart?: { x: number; y: number }; scopeId?: string | null; initialSelection?: string[]; additive?: boolean;
  areaStart?: { x: number; y: number };
  arrowPoint?: 'start' | 'end' | 'control';
};
const typeNames = { frame: '프레임', rectangle: '사각형', ellipse: '원', text: '텍스트', button: '버튼', image: '이미지', arrow: '직선 화살표', 'curved-arrow': '곡선 화살표', callout: '설명 상자' };
const nodeIcon = (type: DesignNode['type'], size = 14) => type === 'frame' ? <Frame size={size} /> : type === 'text' ? <Type size={size} /> : type === 'ellipse' ? <Circle size={size} /> : type === 'image' ? <ImagePlus size={size} /> : type === 'arrow' ? <ArrowRight size={size} /> : type === 'curved-arrow' ? <Spline size={size} /> : type === 'callout' ? <StickyNote size={size} /> : <Square size={size} />;
const isInput = (target: EventTarget | null) => target instanceof HTMLElement && (!!target.closest('input,textarea,select,[contenteditable=true]'));

function Field({ label, value, onCommit, type = 'number', min, max, disabled = false }: { label: string; value: string | number; onCommit: (value: any) => void; type?: string; min?: number; max?: number; disabled?: boolean }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return <label className="field"><span>{label}</span><input aria-label={label} type={type} min={min} max={max} value={draft} disabled={disabled} onChange={e => setDraft(e.target.value)} onBlur={() => {
    if (draft === String(value)) return;
    if (type === 'number') { const number = Number(draft); if (!Number.isFinite(number) || draft.trim() === '' || (min !== undefined && number < min) || (max !== undefined && number > max)) { setDraft(String(value)); return; } onCommit(number); }
    else onCommit(draft);
  }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(String(value)); e.currentTarget.blur(); } }} /></label>;
}

function IconButton({ title, children, onClick, disabled = false, active = false }: { title: string; children: ReactNode; onClick?: () => void; disabled?: boolean; active?: boolean }) {
  return <button className={`icon-button ${active ? 'active' : ''}`} title={title} aria-label={title} disabled={disabled} onClick={onClick}>{children}</button>;
}

function TextEditor({ value, revision, disabled, onCommit }: { value: string; revision: number; disabled: boolean; onCommit: (text: string, revision: number) => Promise<Snapshot | undefined> }) {
  const [draft, setDraft] = useState(value);
  const dirty = useRef(false);
  const startedAt = useRef(revision);
  useEffect(() => { if (!dirty.current) setDraft(value); }, [value]);
  return <textarea aria-label="텍스트 내용" value={draft} disabled={disabled}
    onFocus={() => { startedAt.current = revision; }}
    onChange={event => { dirty.current = true; setDraft(event.target.value); }}
    onBlur={() => {
      if (draft === value) { dirty.current = false; return; }
      // Keep the human's draft if an AI edit arrives while they are typing.
      // A conflicting commit is rejected by the shared engine and can be retried.
      void onCommit(draft, startedAt.current).then(result => { if (result) dirty.current = false; });
    }} />;
}

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const snapshotRef = useRef<Snapshot | null>(null);
  const [mcp, setMcp] = useState<McpStatus | null>(null);
  const [tool, setTool] = useState<Tool>('select');
  const [camera, setCamera] = useState<Camera>({ x: 100, y: 40, zoom: 0.85 });
  const [preview, setPreview] = useState<Record<string, Partial<DesignNode>>>({});
  const [newNode, setNewNode] = useState<DesignNode | null>(null);
  const [marquee, setMarquee] = useState<{ box: SelectionBox; ids: string[] } | null>(null);
  const [modal, setModal] = useState<'mcp' | 'shortcuts' | null>(null);
  const [configTab, setConfigTab] = useState<'vscode' | 'codex'>('vscode');
  const [toast, setToast] = useState('');
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'layers' | 'components'>('layers');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [exportOpen, setExportOpen] = useState(false);
  const [exportScope, setExportScope] = useState<'document' | 'selection' | 'area'>('document');
  const [exportArea, setExportArea] = useState<SelectionBox | null>(null);
  const [areaDraft, setAreaDraft] = useState<SelectionBox | null>(null);
  const [space, setSpace] = useState(false);
  const stage = useRef<SVGSVGElement>(null);
  const drag = useRef<Drag | null>(null);
  const initialized = useRef(false);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const notify = useCallback((message: string) => { setToast(message.replace(/^Error invoking remote method '[^']+': Error: /, '')); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(''), 4200); }, []);
  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => { try { return await action(); } catch (error) { notify(error instanceof Error ? error.message : String(error)); } }, [notify]);
  const accept = useCallback((next: Snapshot, response = false) => {
    if (snapshotRef.current && snapshotRef.current.document.revision > next.document.revision) return;
    // A late IPC response must not overwrite a newer selection event at the same revision.
    if (response && snapshotRef.current?.document.revision === next.document.revision) return;
    snapshotRef.current = next; setSnapshot(next);
  }, []);

  useEffect(() => {
    const unsub = window.laymori.onSnapshot(accept);
    const unsubMcp = window.laymori.onMcpStatus(setMcp);
    void run(async () => { accept(await window.laymori.getSnapshot(), true); setMcp(await window.laymori.getMcpStatus()); });
    return () => { unsub(); unsubMcp(); clearTimeout(toastTimer.current); };
  }, [accept, run]);

  const fit = useCallback(() => {
    const current = snapshotRef.current; const rect = stage.current?.getBoundingClientRect();
    if (!current || !rect) return;
    const nodes = current.document.nodes.filter(n => !n.parentId && n.visible);
    const bounds = boundsFor(nodes, current.document.nodes);
    const zoom = Math.max(0.1, Math.min(1.2, (rect.width - 160) / bounds.width, (rect.height - 210) / bounds.height));
    setCamera({ zoom, x: (rect.width - bounds.width * zoom) / 2 - bounds.x * zoom, y: 65 + (rect.height - 210 - bounds.height * zoom) / 2 - bounds.y * zoom });
  }, []);

  useEffect(() => { if (snapshot && stage.current && !initialized.current) { initialized.current = true; requestAnimationFrame(fit); } }, [snapshot, fit]);
  useEffect(() => { setExportArea(null); setAreaDraft(null); setExportScope('document'); setExportOpen(false); setTool('select'); }, [snapshot?.document.id]);

  const edit = useCallback(async (label: string, operations: Operation[], revision?: number) => {
    const current = snapshotRef.current;
    if (!current || !operations.length) return;
    return run(async () => { const next = await window.laymori.edit({ label, operations, expectedRevision: revision ?? current.document.revision }); accept(next, true); return next; });
  }, [run, accept]);

  const select = useCallback((ids: string[]) => { void run(() => window.laymori.select(ids)); }, [run]);
  const patchNode = useCallback((id: string, patch: Partial<DesignNode>, label = '속성 변경') => { void edit(label, [{ op: 'update', id, patch }]); }, [edit]);

  const copySelection = useCallback(() => { void run(async () => {
    const count = await window.laymori.copySelection();
    if (count) notify(`${count}개 요소를 복사했습니다.`);
  }); }, [run, notify]);
  const pasteSelection = useCallback(() => { void run(async () => {
    const result = await window.laymori.pasteSelection();
    if (result) accept(result, true);
    else notify('붙여넣을 Laymori 요소가 없습니다. 요소를 먼저 복사해 주세요.');
  }); }, [run, notify, accept]);

  const selectedRoots = useCallback((current: Snapshot) => current.document.nodes.filter(n => current.selection.includes(n.id) && !hasSelectedAncestor(n, current)), []);
  function hasSelectedAncestor(n: DesignNode, current: Snapshot): boolean {
    let parentId = n.parentId;
    while (parentId) { if (current.selection.includes(parentId)) return true; parentId = current.document.nodes.find(p => p.id === parentId)?.parentId ?? null; }
    return false;
  }
  function nodeLocked(n: DesignNode, nodes: DesignNode[]): boolean {
    return n.locked || (!!n.parentId && !!nodes.find(p => p.id === n.parentId) && nodeLocked(nodes.find(p => p.id === n.parentId)!, nodes));
  }

  const deleteSelection = useCallback(() => {
    const current = snapshotRef.current; if (!current) return;
    void edit('요소 삭제', selectedRoots(current).filter(n => !nodeLocked(n, current.document.nodes)).map(n => ({ op: 'delete' as const, id: n.id })));
  }, [edit, selectedRoots]);

  const duplicate = useCallback(() => {
    const current = snapshotRef.current; if (!current) return;
    const roots = selectedRoots(current); const ids = new Set(roots.map(n => n.id));
    let changed = true;
    while (changed) { changed = false; for (const n of current.document.nodes) if (n.parentId && ids.has(n.parentId) && !ids.has(n.id)) { ids.add(n.id); changed = true; } }
    const mapping = new Map([...ids].map(id => [id, crypto.randomUUID()]));
    const copies: DesignNode[] = [];
    const addChildren = (parentId: string | null) => {
      for (const n of current.document.nodes.filter(n => n.parentId === parentId && ids.has(n.id))) {
        const root = roots.some(r => r.id === n.id);
        copies.push({ ...n, id: mapping.get(n.id)!, name: root ? `${n.name} 복사` : n.name, parentId: n.parentId ? mapping.get(n.parentId) ?? n.parentId : null, x: n.x + (root ? 24 : 0), y: n.y + (root ? 24 : 0), locked: false });
        addChildren(n.id);
      }
    };
    for (const root of roots) { const n = { ...root, id: mapping.get(root.id)!, name: `${root.name} 복사`, x: root.x + 24, y: root.y + 24, locked: false }; copies.push(n); addChildren(root.id); }
    void edit('요소 복제', copies.map(node => ({ op: 'add' as const, node }))).then(result => { if (result) select(roots.map(n => mapping.get(n.id)!)); });
  }, [edit, selectedRoots, select]);

  const add = useCallback(async (type: DesignNode['type'], patch: Partial<DesignNode> = {}) => {
    const current = snapshotRef.current; if (!current) return;
    const chosen = current.document.nodes.find(n => n.id === current.selection[0]);
    const parent = type === 'frame' || isAnnotation(type) ? null : chosen?.type === 'frame' ? chosen : current.document.nodes.find(n => n.id === chosen?.parentId) ?? current.document.nodes.find(n => n.type === 'frame' && !n.parentId);
    const point = chosen ? worldPosition(chosen, current.document.nodes) : null;
    const node = fitCallout(createNode(type, { parentId: parent?.id ?? null, x: type === 'frame' || isAnnotation(type) ? point && isAnnotation(type) ? point.x + chosen!.width + 48 : Math.max(40, ...current.document.nodes.filter(n => !n.parentId).map(n => n.x + n.width + 80)) : 30, y: point && isAnnotation(type) ? point.y : 80, ...patch }));
    const result = await edit(`${typeNames[type]} 추가`, [{ op: 'add', node }]);
    if (result) { select([node.id]); setTool('select'); }
    return node;
  }, [edit, select]);

  const save = useCallback((saveAs = false) => { void run(async () => { const result = await window.laymori.saveDocument(saveAs); if (result) notify('디자인을 저장했습니다.'); }); }, [run, notify]);
  const open = useCallback(() => { void run(async () => { const result = await window.laymori.openDocument(); if (result) { accept(result, true); requestAnimationFrame(fit); notify('디자인을 열었습니다.'); } }); }, [run, accept, fit, notify]);

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (isInput(event.target)) return;
      const mod = event.ctrlKey || event.metaKey;
      if (event.key === 'Escape') {
        if (drag.current?.mode === 'export-area' || tool === 'export-area') { drag.current = null; setAreaDraft(null); setTool('select'); return; }
        if (drag.current?.mode === 'marquee') { drag.current = null; setMarquee(null); return; }
        setModal(null); setExportOpen(false); setTool('select'); select([]);
      }
      if (modal) return;
      if (event.code === 'Space') { event.preventDefault(); setSpace(true); }
      if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); save(event.shiftKey); }
      else if (mod && event.key.toLowerCase() === 'o') { event.preventDefault(); open(); }
      else if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); void run(() => event.shiftKey ? window.laymori.redo() : window.laymori.undo()); }
      else if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); void run(() => window.laymori.redo()); }
      else if (mod && event.key.toLowerCase() === 'c') { event.preventDefault(); if (!event.repeat) copySelection(); }
      else if (mod && event.key.toLowerCase() === 'v') { event.preventDefault(); pasteSelection(); }
      else if (mod && event.key.toLowerCase() === 'd') { event.preventDefault(); duplicate(); }
      else if (mod && event.key.toLowerCase() === 'a') { event.preventDefault(); select(snapshotRef.current?.document.nodes.filter(n => !n.parentId).map(n => n.id) ?? []); }
      else if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); deleteSelection(); }
      else if (event.key.startsWith('Arrow')) {
        event.preventDefault(); const current = snapshotRef.current; if (!current) return;
        const delta = event.shiftKey ? 10 : 1;
        void edit('요소 이동', selectedRoots(current).filter(n => !nodeLocked(n, current.document.nodes)).map(n => ({ op: 'update', id: n.id, patch: { x: n.x + (event.key === 'ArrowRight' ? delta : event.key === 'ArrowLeft' ? -delta : 0), y: n.y + (event.key === 'ArrowDown' ? delta : event.key === 'ArrowUp' ? -delta : 0) } })));
      } else if (!mod) {
        const keys: Record<string, Tool> = { v: 'select', h: 'hand', f: 'frame', r: 'rectangle', o: 'ellipse', t: 'text', b: 'button', a: 'arrow', c: 'curved-arrow', n: 'callout' };
        if (keys[event.key.toLowerCase()]) setTool(keys[event.key.toLowerCase()]);
        if (event.key === '1') fit();
        if (event.key === '?') setModal('shortcuts');
      }
    };
    const keyup = (event: KeyboardEvent) => { if (event.code === 'Space') setSpace(false); };
    const blur = () => setSpace(false);
    window.addEventListener('keydown', keydown); window.addEventListener('keyup', keyup); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', keydown); window.removeEventListener('keyup', keyup); window.removeEventListener('blur', blur); };
  }, [modal, save, open, run, duplicate, deleteSelection, select, edit, selectedRoots, fit, copySelection, pasteSelection, tool]);

  function toWorld(clientX: number, clientY: number) { const rect = stage.current!.getBoundingClientRect(); return { x: (clientX - rect.left - camera.x) / camera.zoom, y: (clientY - rect.top - camera.y) / camera.zoom }; }
  function pointerDown(event: ReactPointerEvent<SVGSVGElement>) {
    if (!snapshot || event.button > 1) return;
    stage.current?.setPointerCapture(event.pointerId);
    const base = { startX: event.clientX, startY: event.clientY, revision: snapshot.document.revision, camera: { ...camera }, nodes: [] as DesignNode[] };
    if (event.button === 1 || tool === 'hand' || space) { drag.current = { ...base, mode: 'pan' }; return; }
    if (tool === 'export-area') {
      drag.current = { ...base, mode: 'export-area', areaStart: toWorld(event.clientX, event.clientY) };
      return;
    }
    const target = event.target as SVGElement;
    const arrowPoint = target.dataset.arrowPoint as Drag['arrowPoint'];
    if (arrowPoint && snapshot.selection.length === 1) {
      const node = snapshot.document.nodes.find(n => n.id === snapshot.selection[0]);
      if (node && isArrow(node.type) && !nodeLocked(node, snapshot.document.nodes)) drag.current = { ...base, mode: 'arrow-point', arrowPoint, nodes: [node] };
      return;
    }
    const handle = target.dataset.handle;
    if (handle && snapshot.selection.length === 1) {
      const node = snapshot.document.nodes.find(n => n.id === snapshot.selection[0]);
      if (node && !nodeLocked(node, snapshot.document.nodes)) drag.current = { ...base, mode: 'resize', corner: handle, nodes: [node] };
      return;
    }
    if (tool !== 'select' && tool !== 'image') {
      const point = toWorld(event.clientX, event.clientY);
      const hitFrame = [...snapshot.document.nodes].reverse().find(n => { if (n.type !== 'frame' || !n.visible || nodeLocked(n, snapshot.document.nodes)) return false; const p = worldPosition(n, snapshot.document.nodes); return point.x >= p.x && point.x <= p.x + n.width && point.y >= p.y && point.y <= p.y + n.height; });
      const parent = tool === 'frame' || isAnnotation(tool) ? null : hitFrame;
      const pos = parent ? worldPosition(parent, snapshot.document.nodes) : { x: 0, y: 0 };
      const node = createNode(tool, { parentId: parent?.id ?? null, x: Math.round(point.x - pos.x), y: Math.round(point.y - pos.y) });
      drag.current = { ...base, mode: 'create', created: node }; setNewNode(node); return;
    }
    if (target.closest('[data-selection-move]')) {
      drag.current = { ...base, mode: 'move', nodes: selectedRoots(snapshot).filter(n => !nodeLocked(n, snapshot.document.nodes)) };
      return;
    }
    const nodeId = target.closest('[data-node-id]')?.getAttribute('data-node-id');
    const hitNode = snapshot.document.nodes.find(n => n.id === nodeId);
    // A blank gap inside a multi-selection belongs to that selection, not to
    // the background frame. Keep the selection intact when starting a move.
    if (!event.shiftKey && snapshot.selection.length > 1 && (!hitNode || hitNode.type === 'frame')) {
      const point = toWorld(event.clientX, event.clientY);
      const selectedNodes = snapshot.document.nodes.filter(n => snapshot.selection.includes(n.id));
      const bounds = boundsFor(selectedNodes, snapshot.document.nodes);
      if (point.x >= bounds.x && point.x <= bounds.x + bounds.width && point.y >= bounds.y && point.y <= bounds.y + bounds.height) {
        drag.current = { ...base, mode: 'move', nodes: selectedRoots(snapshot).filter(n => !nodeLocked(n, snapshot.document.nodes)) };
        return;
      }
    }
    if (!nodeId || (hitNode?.type === 'frame' && !target.closest('[data-frame-label]'))) {
      drag.current = { ...base, mode: 'marquee', marqueeStart: toWorld(event.clientX, event.clientY), scopeId: hitNode?.id ?? null, initialSelection: [...snapshot.selection], additive: event.shiftKey };
      return;
    }
    const ids = event.shiftKey ? snapshot.selection.includes(nodeId) ? snapshot.selection.filter(id => id !== nodeId) : [...snapshot.selection, nodeId] : snapshot.selection.includes(nodeId) ? snapshot.selection : [nodeId];
    if (ids.join() !== snapshot.selection.join()) select(ids);
    const nodes = selectedRoots({ ...snapshot, selection: ids }).filter(n => !nodeLocked(n, snapshot.document.nodes));
    drag.current = { ...base, mode: 'move', nodes };
  }
  function pointerMove(event: ReactPointerEvent<SVGSVGElement>) {
    const active = drag.current; if (!active) return;
    const dx = (event.clientX - active.startX) / active.camera.zoom, dy = (event.clientY - active.startY) / active.camera.zoom;
    if (active.mode === 'pan') { setCamera({ ...active.camera, x: active.camera.x + event.clientX - active.startX, y: active.camera.y + event.clientY - active.startY }); return; }
    if (active.mode === 'export-area') {
      const start = active.areaStart!;
      setAreaDraft(selectionBox(start, { x: start.x + dx, y: start.y + dy }));
      return;
    }
    if (active.mode === 'marquee') {
      if (Math.hypot(event.clientX - active.startX, event.clientY - active.startY) < 3) return;
      const start = active.marqueeStart!;
      const box = selectionBox(start, { x: start.x + dx, y: start.y + dy });
      const ids = nodesInSelectionBox(snapshotRef.current!.document.nodes, box, active.scopeId);
      setMarquee({ box, ids: active.additive ? [...new Set([...active.initialSelection!, ...ids])] : ids });
      return;
    }
    if (active.mode === 'create' && active.created) {
      setNewNode(creationNode(active, event.clientX, event.clientY)); return;
    }
    setPreview(dragPatches(active, event.clientX, event.clientY));
  }
  function creationNode(active: Drag, clientX: number, clientY: number) {
    const n = active.created!;
    const dx = (clientX - active.startX) / active.camera.zoom, dy = (clientY - active.startY) / active.camera.zoom;
    if (Math.abs(dx) + Math.abs(dy) < 5) return n;
    if (isArrow(n.type)) return arrowFromPoints(n, { x: n.x, y: n.y }, { x: n.x + dx, y: n.y + dy });
    return fitCallout({ ...n, x: n.x + Math.min(0, dx), y: n.y + Math.min(0, dy), width: Math.max(n.type === 'callout' ? 100 : 1, Math.round(Math.abs(dx))), height: Math.max(1, Math.round(Math.abs(dy))) });
  }
  function dragPatches(active: Drag, clientX: number, clientY: number) {
    const dx = (clientX - active.startX) / active.camera.zoom, dy = (clientY - active.startY) / active.camera.zoom;
    const patches: Record<string, Partial<DesignNode>> = {};
    for (const n of active.nodes) {
      if (active.mode === 'move') patches[n.id] = { x: Math.round(n.x + dx), y: Math.round(n.y + dy) };
      else if (active.mode === 'arrow-point') {
        const geometry = arrowGeometry(n);
        const point = (key: 'start' | 'end' | 'control') => ({ x: n.x + geometry[key].x + (active.arrowPoint === key ? dx : 0), y: n.y + geometry[key].y + (active.arrowPoint === key ? dy : 0) });
        const adjusted = arrowFromPoints(n, point('start'), point('end'), point('control'));
        const { x, y, width, height, arrowStartX, arrowStartY, arrowEndX, arrowEndY, arrowControlX, arrowControlY } = adjusted;
        patches[n.id] = { x, y, width, height, arrowStartX, arrowStartY, arrowEndX, arrowEndY, arrowControlX, arrowControlY };
      }
      else {
        const left = active.corner?.includes('w'), top = active.corner?.includes('n');
        const width = Math.max(1, Math.min(10000, Math.round(n.width + (left ? -dx : dx))));
        const height = Math.max(1, Math.min(10000, Math.round(n.height + (top ? -dy : dy))));
        const fitted = fitCallout({ ...n, width, height });
        patches[n.id] = { width, height: fitted.height, x: left ? n.x + n.width - width : n.x, y: top ? n.y + n.height - fitted.height : n.y };
      }
    }
    return patches;
  }
  async function pointerUp(event: ReactPointerEvent<SVGSVGElement>) {
    const active = drag.current; drag.current = null;
    if (stage.current?.hasPointerCapture(event.pointerId)) stage.current.releasePointerCapture(event.pointerId);
    if (!active) return;
    if (active.mode === 'export-area') {
      const start = active.areaStart!;
      const box = selectionBox(start, { x: start.x + (event.clientX - active.startX) / active.camera.zoom, y: start.y + (event.clientY - active.startY) / active.camera.zoom });
      if (box.width >= 1 && box.height >= 1 && Math.hypot(event.clientX - active.startX, event.clientY - active.startY) >= 3) {
        setExportArea({ x: Math.round(box.x), y: Math.round(box.y), width: Math.max(1, Math.round(box.width)), height: Math.max(1, Math.round(box.height)) }); setExportScope('area'); setExportOpen(true);
      }
      setAreaDraft(null); setTool('select');
    }
    else if (active.mode === 'marquee') {
      const moved = Math.hypot(event.clientX - active.startX, event.clientY - active.startY) >= 3;
      if (moved) {
        const start = active.marqueeStart!;
        const box = selectionBox(start, { x: start.x + (event.clientX - active.startX) / active.camera.zoom, y: start.y + (event.clientY - active.startY) / active.camera.zoom });
        const ids = nodesInSelectionBox(snapshotRef.current!.document.nodes, box, active.scopeId);
        await run(() => window.laymori.select(active.additive ? [...new Set([...active.initialSelection!, ...ids])] : ids));
      } else if (active.scopeId) {
        const previous = active.initialSelection!;
        select(active.additive ? previous.includes(active.scopeId) ? previous.filter(id => id !== active.scopeId) : [...previous, active.scopeId] : [active.scopeId]);
      } else if (!active.additive) select([]);
      setMarquee(null);
    }
    else if (active.mode === 'create' && active.created) { const node = creationNode(active, event.clientX, event.clientY); const result = await edit(`${typeNames[node.type]} 그리기`, [{ op: 'add', node }], active.revision); if (result) select([node.id]); setNewNode(null); setTool('select'); }
    else if (active.mode !== 'pan') {
      const finalPatches = dragPatches(active, event.clientX, event.clientY);
      const operations: Operation[] = Object.entries(finalPatches).filter(([id, patch]) => { const old = active.nodes.find(n => n.id === id); return old && Object.entries(patch).some(([key, value]) => old[key as keyof DesignNode] !== value); }).map(([id, patch]) => ({ op: 'update', id, patch }));
      await edit(active.mode === 'arrow-point' ? '화살표 모양 변경' : active.mode === 'resize' ? '크기 변경' : '요소 이동', operations, active.revision);
    }
    setPreview({});
  }
  function zoomAt(nextZoom: number | ((currentZoom: number) => number), clientX?: number, clientY?: number) {
    const rect = stage.current?.getBoundingClientRect(); if (!rect) return;
    setCamera(current => {
      const zoom = Math.max(0.1, Math.min(4, typeof nextZoom === 'function' ? nextZoom(current.zoom) : nextZoom));
      const x = clientX === undefined ? rect.width / 2 : clientX - rect.left, y = clientY === undefined ? rect.height / 2 : clientY - rect.top;
      return { zoom, x: x - (x - current.x) * zoom / current.zoom, y: y - (y - current.y) * zoom / current.zoom };
    });
  }
  useEffect(() => {
    const element = stage.current; if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (drag.current) return;
      if (event.ctrlKey || event.metaKey) {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
        const delta = Math.max(-100, Math.min(100, event.deltaY * unit));
        zoomAt(current => current * Math.exp(-delta * 0.0008), event.clientX, event.clientY);
      }
      else setCamera(current => ({ ...current, x: current.x - (event.shiftKey ? event.deltaY : event.deltaX), y: current.y - (event.shiftKey ? 0 : event.deltaY) }));
    };
    element.addEventListener('wheel', wheel, { passive: false }); return () => element.removeEventListener('wheel', wheel);
  }, [!!snapshot]);

  if (!snapshot) return <div className="loading"><div className="brand-symbol">L</div><span>Laymori를 준비하고 있어요.</span></div>;
  const doc = snapshot.document;
  const nodes = doc.nodes.map(n => ({ ...n, ...preview[n.id] }));
  const selectionIds = marquee?.ids ?? snapshot.selection;
  const selected = nodes.filter(n => selectionIds.includes(n.id));
  const current = selected.length === 1 ? selected[0] : null;
  const currentLocked = current ? nodeLocked(current, nodes) : false;
  const selectedBounds = selected.length ? boundsFor(selected, nodes) : null;
  const frameCount = nodes.filter(n => n.type === 'frame').length;
  const crop = areaDraft ?? (exportScope === 'area' ? exportArea : null);
  const config = mcp ? configTab === 'vscode'
    ? JSON.stringify({ servers: { laymori: { type: 'http', url: mcp.url, headers: { Authorization: `Bearer ${mcp.token}` } } } }, null, 2)
    : `[mcp_servers.laymori]\nurl = "${mcp.url}"\nbearer_token_env_var = "LAYMORI_MCP_TOKEN"\n\n# LAYMORI_MCP_TOKEN 환경 변수에 아래 연결 토큰을 설정하세요.\n# 설정 후 Codex를 다시 실행하세요.` : '';

  function renderTree(parentId: string | null, depth = 0): ReactNode {
    return [...nodes.filter(n => n.parentId === parentId)].reverse().map(n => {
      const children = nodes.some(child => child.parentId === n.id);
      const searchMatch = !search || n.name.toLowerCase().includes(search.toLowerCase());
      return <div key={n.id}>
        {searchMatch && <div className={`layer-row ${selectionIds.includes(n.id) ? 'selected' : ''} ${!n.visible ? 'dim' : ''}`} style={{ paddingLeft: 12 + depth * 14 }} data-layer-id={n.id} onClick={event => select(event.shiftKey ? snapshot!.selection.includes(n.id) ? snapshot!.selection.filter(id => id !== n.id) : [...snapshot!.selection, n.id] : [n.id])}>
          <button className="layer-chevron" aria-label={`${n.name} 펼치기`} onClick={event => { event.stopPropagation(); setCollapsed(old => { const next = new Set(old); if (next.has(n.id)) next.delete(n.id); else next.add(n.id); return next; }); }}>{children ? collapsed.has(n.id) ? <ChevronRight size={11} /> : <ChevronDown size={11} /> : null}</button>
          <span className="layer-kind">{nodeIcon(n.type)}</span><span className="layer-name">{n.name}</span>
          <button className={`layer-action ${!n.visible ? 'always' : ''}`} aria-label={`${n.name} ${n.visible ? '숨기기' : '표시'}`} onClick={event => { event.stopPropagation(); patchNode(n.id, { visible: !n.visible }, '표시 상태 변경'); }}>{n.visible ? <Eye size={12} /> : <EyeOff size={12} />}</button>
          <button className={`layer-action ${n.locked ? 'always' : ''}`} aria-label={`${n.name} ${n.locked ? '잠금 해제' : '잠금'}`} onClick={event => { event.stopPropagation(); patchNode(n.id, { locked: !n.locked }, '잠금 변경'); }}>{n.locked ? <LockKeyhole size={12} /> : <UnlockKeyhole size={12} />}</button>
        </div>}
        {(!collapsed.has(n.id) || search) && renderTree(n.id, depth + 1)}
      </div>;
    });
  }
  function renderNodes(parentId: string | null): ReactNode {
    return nodes.filter(n => n.parentId === parentId && n.visible).map(n => <g key={n.id} transform={`translate(${n.x} ${n.y})`} opacity={n.opacity} data-node-id={n.id} style={{ cursor: tool === 'select' && selectionIds.includes(n.id) && !nodeLocked(n, nodes) ? 'move' : undefined }}>
      <NodeView node={n} zoom={camera.zoom} />
      {n.type === 'frame' && <><defs><clipPath id={`frameclip-${n.id}`}><rect width={n.width} height={n.height} rx={n.radius} /></clipPath></defs><g clipPath={`url(#frameclip-${n.id})`}>{renderNodes(n.id)}</g></>}
    </g>);
  }

  return <div className="app-shell">
    <header className="titlebar">
      <div className="brand"><div className="brand-symbol">L</div><strong>Laymori<span> / </span></strong><span className="document-title">{doc.name}</span>{snapshot.dirty && <span className="dirty-dot" title="저장하지 않은 변경" />}</div>
      <div className="titlebar-actions"><span className="local-badge"><ShieldCheck size={13} /> 로컬 워크스페이스</span><button className="mcp-top" onClick={() => setModal('mcp')}><span className={`status-dot ${mcp?.running ? 'online' : ''}`} />MCP {mcp?.running ? '실행 중' : '중지'}<ChevronDown size={12} /></button></div>
    </header>
    <div className="commandbar">
      <div className="file-actions"><IconButton title="새 디자인" onClick={() => void run(async () => { accept(await window.laymori.newDocument(), true); requestAnimationFrame(fit); })}><FilePlus2 size={16} /></IconButton><IconButton title="열기 (Ctrl+O)" onClick={open}><FolderOpen size={17} /></IconButton><IconButton title="복사 (Ctrl+C)" disabled={!snapshot.selection.length} onClick={copySelection}><Copy size={16} /></IconButton><IconButton title="붙여넣기 (Ctrl+V)" onClick={pasteSelection}><ClipboardPaste size={16} /></IconButton><span className="separator" /><IconButton title="실행 취소 (Ctrl+Z)" disabled={!snapshot.canUndo} onClick={() => void run(() => window.laymori.undo())}><Undo2 size={16} /></IconButton><IconButton title="다시 실행 (Ctrl+Shift+Z)" disabled={!snapshot.canRedo} onClick={() => void run(() => window.laymori.redo())}><Redo2 size={16} /></IconButton></div>
      <div className="breadcrumb"><Layers size={13} /><span>디자인</span><ChevronRight size={12} /><span className="breadcrumb-current">페이지 1</span></div>
      <div className="command-actions"><button className="button subtle" onClick={() => save()}><ArrowDownToLine size={14} />저장</button><div className="export-wrap"><button className="button primary" onClick={() => setExportOpen(!exportOpen)}>내보내기<ChevronDown size={13} /></button>{exportOpen && <div className="dropdown export-menu"><div className="export-scope"><span>내보낼 범위</span><div className="export-scope-buttons"><button aria-label="전체 문서 범위" aria-pressed={exportScope === 'document'} onClick={() => setExportScope('document')}>전체 문서</button><button aria-label="선택 항목 범위" aria-pressed={exportScope === 'selection'} disabled={!snapshot.selection.length} onClick={() => setExportScope('selection')}>선택 항목</button><button aria-label="내보낼 영역 지정" aria-pressed={exportScope === 'area'} onClick={() => { setTool('export-area'); setAreaDraft(null); setExportOpen(false); }}>영역 지정</button></div><small>{exportScope === 'document' ? '모든 화면과 요소를 한 이미지로' : exportScope === 'selection' ? `선택한 ${snapshot.selection.length}개 항목만 내보내기` : exportArea ? `지정 영역 · ${Math.round(exportArea.width)} × ${Math.round(exportArea.height)} px` : '캔버스에서 내보낼 영역을 그려 주세요'}</small></div>{(['png', 'svg'] as const).map(format => <button key={format} disabled={exportScope === 'selection' && !snapshot.selection.length || exportScope === 'area' && !exportArea} onClick={() => { setExportOpen(false); void run(async () => { const options = exportScope === 'area' && exportArea ? { scope: 'area' as const, bounds: exportArea } : { scope: exportScope === 'selection' ? 'selection' as const : 'document' as const }; if (await window.laymori.exportImage(format, options)) notify(`${format.toUpperCase()} 파일을 내보냈습니다.`); }); }}>{format.toUpperCase()} 이미지<ArrowUpRight size={13} /></button>)}<div className="export-divider" /><button disabled={!snapshot.selection.length} onClick={() => { setExportOpen(false); void run(async () => { if (await window.laymori.saveSelection()) notify('선택 항목을 별도 Laymori 파일로 저장했습니다.'); }); }}>선택 항목 별도 저장<span className="format-tag">.laymori</span></button><button onClick={() => { setExportOpen(false); save(true); }}>문서 전체 다른 이름으로 저장<Copy size={13} /></button></div>}</div></div>
    </div>
    <main className="workspace">
      <aside className="left-panel">
        <div className="panel-tabs"><button className={tab === 'layers' ? 'chosen' : ''} onClick={() => setTab('layers')}>레이어</button><button className={tab === 'components' ? 'chosen' : ''} onClick={() => setTab('components')}>요소</button><span /><Layers size={14} /></div>
        {tab === 'layers' ? <>
          <div className="search-box"><Search size={13} /><input aria-label="레이어 검색" placeholder="레이어 검색" value={search} onChange={e => setSearch(e.target.value)} /><kbd>⌕</kbd></div>
          <div className="page-label"><span className="page-dot" />페이지 1<span>{nodes.length}</span></div>
          <div className="layer-list">{renderTree(null)}{!nodes.length && <div className="empty-layers"><Layers size={25} /><p>첫 번째 요소를 추가해 보세요.</p><button className="button subtle" onClick={() => void add('frame')}>프레임 추가</button></div>}</div>
        </> : <div className="component-list"><p className="section-kicker">BUILDING BLOCKS</p><h3>아이디어의 시작점</h3><p>필요한 요소를 캔버스에 추가하세요.</p><div className="component-grid">{(['frame', 'rectangle', 'ellipse', 'text', 'button', 'image', 'arrow', 'curved-arrow', 'callout'] as const).map(type => <button key={type} onClick={() => type === 'image' ? void run(async () => { const n = await window.laymori.importImage(); if (n) await add('image', n); }) : void add(type)}>{nodeIcon(type, 25)}<span>{typeNames[type]}</span></button>)}</div><div className="note-card"><Sparkles size={16} /><span>AI에게 원하는 화면을 설명해도<br />같은 요소들로 만들어져요.</span></div></div>}
        <div className="workspace-card"><div className="workspace-emblem"><ShieldCheck size={17} /></div><div><strong>내 컴퓨터에 저장</strong><span>클라우드 업로드 없는 디자인</span></div><span className="tiny-green-dot" /></div>
      </aside>

      <section className="canvas-panel">
        <div className="canvas-heading"><span>{frameCount} FRAMES</span><span>DESIGN SOMETHING THAT MATTERS.</span></div>
        <svg ref={stage} className={`canvas ${tool === 'hand' || space ? 'pan-tool' : tool !== 'select' ? 'draw-tool' : ''}`} data-testid="canvas" data-document-revision={doc.revision} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={event => void pointerUp(event)} onPointerCancel={() => { drag.current = null; setPreview({}); setNewNode(null); setMarquee(null); setAreaDraft(null); }} onDoubleClick={event => { const id = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-node-id]')?.getAttribute('data-node-id'); const n = nodes.find(n => n.id === id); if (n && hasText(n.type)) document.querySelector<HTMLTextAreaElement>('[aria-label="텍스트 내용"]')?.focus(); }}>
          <defs><pattern id="canvas-grid" x={camera.x} y={camera.y} width={20 * camera.zoom} height={20 * camera.zoom} patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r="0.8" fill="#CFD3DF" /></pattern></defs>
          <rect width="100%" height="100%" fill="url(#canvas-grid)" />
          <g transform={`translate(${camera.x} ${camera.y}) scale(${camera.zoom})`}>
            {nodes.filter(n => !n.parentId && n.visible).map(n => <text key={`label-${n.id}`} data-node-id={n.id} data-frame-label="true" style={{ pointerEvents: 'all', cursor: 'move' }} x={n.x} y={n.y - 12 / camera.zoom} className="frame-label" fontSize={10 / camera.zoom}>{n.name} <tspan fill="#A9AAB7">{Math.round(n.width)} × {Math.round(n.height)}</tspan></text>)}
            {renderNodes(null)}
            {newNode && <g transform={`translate(${newNode.x + (newNode.parentId ? worldPosition(nodes.find(n => n.id === newNode.parentId)!, nodes).x : 0)} ${newNode.y + (newNode.parentId ? worldPosition(nodes.find(n => n.id === newNode.parentId)!, nodes).y : 0)})`} opacity={0.7} pointerEvents="none"><NodeView node={newNode} zoom={camera.zoom} /></g>}
            {selectedBounds && !marquee && <g className="selection-overlay"><rect x={selectedBounds.x} y={selectedBounds.y} width={selectedBounds.width} height={selectedBounds.height} fill="none" stroke="#7661E8" strokeWidth={1.5 / camera.zoom} pointerEvents="none" />{selected.some(n => !nodeLocked(n, nodes)) && <rect data-selection-move="true" data-testid="selection-move-target" x={selectedBounds.x} y={selectedBounds.y} width={selectedBounds.width} height={selectedBounds.height} fill="none" stroke="transparent" strokeWidth={10 / camera.zoom} pointerEvents="stroke" style={{ cursor: 'move' }} />}{selected.length === 1 && !currentLocked && !isArrow(current!.type) && [['nw', selectedBounds.x, selectedBounds.y], ['ne', selectedBounds.x + selectedBounds.width, selectedBounds.y], ['sw', selectedBounds.x, selectedBounds.y + selectedBounds.height], ['se', selectedBounds.x + selectedBounds.width, selectedBounds.y + selectedBounds.height]].map(([corner, x, y]) => <rect key={corner} data-handle={corner} x={Number(x) - 4 / camera.zoom} y={Number(y) - 4 / camera.zoom} width={8 / camera.zoom} height={8 / camera.zoom} fill="#FFFFFF" stroke="#7661E8" strokeWidth={1.2 / camera.zoom} style={{ cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize' }} />)}<g transform={`translate(${selectedBounds.x + selectedBounds.width / 2} ${selectedBounds.y + selectedBounds.height + 22 / camera.zoom})`} pointerEvents="none"><rect x={-42 / camera.zoom} y={-9 / camera.zoom} width={84 / camera.zoom} height={18 / camera.zoom} rx={4 / camera.zoom} fill="#7661E8" /><text textAnchor="middle" dominantBaseline="central" fontSize={9 / camera.zoom} fill="white">{Math.round(selectedBounds.width)} × {Math.round(selectedBounds.height)}</text></g></g>}
            {current && isArrow(current.type) && !currentLocked && !marquee && (() => {
              const geometry = arrowGeometry(current), pos = worldPosition(current, nodes);
              const points = current.type === 'curved-arrow' ? ['start', 'end', 'control'] as const : ['start', 'end'] as const;
              return <g transform={`translate(${pos.x} ${pos.y})`}>
                {current.type === 'curved-arrow' && <path d={`M ${geometry.start.x} ${geometry.start.y} L ${geometry.control.x} ${geometry.control.y} L ${geometry.end.x} ${geometry.end.y}`} fill="none" stroke="#A89CCB" strokeWidth={1 / camera.zoom} strokeDasharray={`${4 / camera.zoom} ${4 / camera.zoom}`} pointerEvents="none" />}
                {points.map(point => <circle key={point} data-arrow-point={point} aria-label={point === 'control' ? '곡선 조절점' : point === 'start' ? '화살표 시작점' : '화살표 끝점'} cx={geometry[point].x} cy={geometry[point].y} r={6 / camera.zoom} fill={point === 'control' ? '#EDE7FB' : '#FFFFFF'} stroke="#7661E8" strokeWidth={1.5 / camera.zoom} style={{ cursor: 'crosshair' }} />)}
              </g>;
            })()}
            {marquee && <g pointerEvents="none"><rect data-testid="selection-marquee" x={marquee.box.x} y={marquee.box.y} width={marquee.box.width} height={marquee.box.height} fill="#7661E8" fillOpacity={0.09} stroke="#7661E8" strokeWidth={1 / camera.zoom} />{selected.map(n => { const pos = worldPosition(n, nodes); return <rect key={`marquee-${n.id}`} x={pos.x} y={pos.y} width={n.width} height={n.height} fill="none" stroke="#7661E8" strokeWidth={1.2 / camera.zoom} />; })}</g>}
            {crop && <g pointerEvents="none"><rect data-testid="export-area" x={crop.x} y={crop.y} width={crop.width} height={crop.height} fill="#339A9A" fillOpacity={0.04} stroke="#339A9A" strokeWidth={1.5 / camera.zoom} strokeDasharray={`${6 / camera.zoom} ${4 / camera.zoom}`} /><text x={crop.x} y={crop.y - 10 / camera.zoom} fill="#278A8A" fontSize={10 / camera.zoom}>내보낼 영역 · {Math.round(crop.width)} × {Math.round(crop.height)}</text></g>}
          </g>
        </svg>
        {!nodes.length && <div className="canvas-empty"><span className="empty-spark"><Sparkles size={24} /></span><h2>여기서 시작하는 새로운 아이디어.</h2><p>프레임을 추가하거나, AI에게 첫 화면을 부탁해 보세요.</p><button className="button primary" onClick={() => void add('frame')}>첫 프레임 만들기<Plus size={15} /></button></div>}
        <div className="canvas-zoom"><IconButton title="축소" onClick={() => zoomAt(camera.zoom / 1.2)}><Minus size={13} /></IconButton><span>{Math.round(camera.zoom * 100)}%</span><IconButton title="확대" onClick={() => zoomAt(camera.zoom * 1.2)}><Plus size={13} /></IconButton><span className="separator" /><IconButton title="전체 보기 (1)" onClick={fit}><Maximize size={13} /></IconButton></div>
        <div className="floating-tools">{([{ tool: 'select', icon: <MousePointer2 size={18} />, label: '선택 (V)' }, { tool: 'hand', icon: <Hand size={18} />, label: '이동 (H / Space)' }, { tool: 'frame', icon: <Frame size={18} />, label: '프레임 (F)' }, { tool: 'rectangle', icon: <Square size={18} />, label: '사각형 (R)' }, { tool: 'ellipse', icon: <Circle size={18} />, label: '원 (O)' }, { tool: 'text', icon: <Type size={18} />, label: '텍스트 (T)' }, { tool: 'button', icon: <span className="button-tool-icon">B</span>, label: '버튼 (B)' }, { tool: 'arrow', icon: <ArrowRight size={18} />, label: '직선 화살표 (A)' }, { tool: 'curved-arrow', icon: <Spline size={18} />, label: '곡선 화살표 (C)' }, { tool: 'callout', icon: <StickyNote size={18} />, label: '설명 상자 (N)' }] as const).map(item => <IconButton key={item.tool} title={item.label} active={tool === item.tool} onClick={() => setTool(item.tool)}>{item.icon}</IconButton>)}<span className="separator" /><IconButton title="이미지 가져오기" onClick={() => void run(async () => { const image = await window.laymori.importImage(); if (image) await add('image', image); })}><ImagePlus size={18} /></IconButton></div>
        <span className="canvas-tip">{tool === 'export-area' ? '드래그하여 내보낼 영역 지정 · Esc로 취소' : tool === 'select' ? '빈 곳 드래그로 영역 선택 · Shift로 추가 · Space로 이동' : tool === 'hand' ? '드래그하여 캔버스를 이동하세요' : '클릭하거나 드래그하여 요소를 만드세요'}</span>
      </section>

      <aside className="right-panel">
        <div className="inspector-heading"><span>디자인</span><Settings2 size={15} /></div>
        <div className="inspector-scroll">{current ? <>
          <div className="selection-title"><span className="type-badge">{nodeIcon(current.type, 16)}</span><Field label="요소 이름" type="text" value={current.name} disabled={currentLocked} onCommit={name => patchNode(current.id, { name }, '레이어 이름 변경')} /><IconButton title="요소 복제 (Ctrl+D)" onClick={duplicate}><Copy size={13} /></IconButton></div>
          <div className="inspector-section"><div className="section-title">위치와 크기<span>px</span></div><div className="fields-grid"><Field label="X" value={current.x} disabled={currentLocked} onCommit={x => patchNode(current.id, { x })} /><Field label="Y" value={current.y} disabled={currentLocked} onCommit={y => patchNode(current.id, { y })} /><Field label="W" value={current.width} min={1} max={10000} disabled={currentLocked} onCommit={width => patchNode(current.id, { width })} /><Field label="H" value={current.height} min={1} max={10000} disabled={currentLocked} onCommit={height => patchNode(current.id, { height })} /></div><div className="fields-grid extra-fields"><Field label="모서리" value={current.radius} min={0} max={5000} disabled={currentLocked} onCommit={radius => patchNode(current.id, { radius })} /><Field label="불투명도 %" value={Math.round(current.opacity * 100)} min={0} max={100} disabled={currentLocked} onCommit={opacity => patchNode(current.id, { opacity: opacity / 100 })} /></div></div>
          {hasText(current.type) && <div className="inspector-section"><div className="section-title">텍스트<Type size={13} /></div><TextEditor key={current.id} value={current.text} revision={doc.revision} disabled={currentLocked} onCommit={(text, revision) => edit('텍스트 편집', [{ op: 'update', id: current.id, patch: { text } }], revision)} /><div className="fields-grid"><Field label="크기" value={current.fontSize} min={1} max={500} disabled={currentLocked} onCommit={fontSize => patchNode(current.id, { fontSize })} /><label className="field"><span>굵기</span><select aria-label="글자 굵기" value={current.fontWeight} disabled={currentLocked} onChange={e => patchNode(current.id, { fontWeight: e.target.value as DesignNode['fontWeight'] })}><option value="400">Regular</option><option value="500">Medium</option><option value="600">SemiBold</option><option value="700">Bold</option></select></label></div><div className="align-buttons">{(['left', 'center', 'right'] as const).map(align => <IconButton key={align} title={`텍스트 ${align} 정렬`} active={current.align === align} disabled={currentLocked} onClick={() => patchNode(current.id, { align })}>{align === 'left' ? <AlignLeft size={15} /> : align === 'center' ? <AlignCenter size={15} /> : <AlignRight size={15} />}</IconButton>)}</div><ColorRow label="글자 색상" value={current.textColor} disabled={currentLocked} onChange={textColor => patchNode(current.id, { textColor })} /></div>}
          {current.type !== 'text' && !isArrow(current.type) && <div className="inspector-section"><div className="section-title">채우기<Plus size={13} /></div><ColorRow label="배경 색상" value={current.fill} disabled={currentLocked} onChange={fill => patchNode(current.id, { fill })} /></div>}
          <div className="inspector-section"><div className="section-title">{isArrow(current.type) ? '화살표 선' : '테두리'}<Square size={12} /></div><ColorRow label="테두리 색상" value={current.stroke} disabled={currentLocked} onChange={stroke => patchNode(current.id, { stroke })} /><div className="spaced-field"><Field label="두께" value={current.strokeWidth} min={0} max={100} disabled={currentLocked} onCommit={strokeWidth => patchNode(current.id, { strokeWidth })} /></div></div>
          {isArrow(current.type) && <div className="inspector-section"><button className="button subtle" disabled={currentLocked} onClick={() => patchNode(current.id, { arrowStartX: current.arrowEndX, arrowStartY: current.arrowEndY, arrowEndX: current.arrowStartX, arrowEndY: current.arrowStartY }, '화살표 방향 뒤집기')}><ArrowRight size={14} />방향 뒤집기</button><p className="annotation-hint">양 끝의 원을 드래그해 위치를 조절하세요.{current.type === 'curved-arrow' && ' 가운데 원으로 곡률을 조절할 수 있어요.'}</p></div>}
          <div className="inspector-section element-actions"><button className="button subtle" onClick={() => patchNode(current.id, { locked: !current.locked }, '잠금 변경')}>{current.locked ? <UnlockKeyhole size={14} /> : <LockKeyhole size={14} />}{current.locked ? '잠금 해제' : '요소 잠금'}</button><IconButton title="선택한 요소 삭제" disabled={currentLocked} onClick={deleteSelection}><Trash2 size={15} /></IconButton></div>
        </> : selected.length > 1 ? <div className="inspector-section multi-selection"><Layers size={24} /><h3>{selected.length}개 요소 선택</h3><p>함께 이동하거나 복제할 수 있어요.</p><button className="button subtle" onClick={duplicate}><Copy size={14} />선택 요소 복제</button><button className="button subtle" onClick={deleteSelection}><Trash2 size={14} />선택 요소 삭제</button></div> : <>
          <div className="document-inspector"><div className="document-icon"><Frame size={23} /></div><p className="section-kicker">YOUR LOCAL CANVAS</p><h2>작은 아이디어를<br />선명한 화면으로.</h2><p>요소를 선택하면 이곳에서<br />디자인을 다듬을 수 있어요.</p><div className="document-stats"><div><strong>{frameCount}</strong><span>프레임</span></div><div><strong>{nodes.length}</strong><span>요소</span></div></div></div>
          <div className="inspector-section"><div className="section-title">문서 이름</div><Field label="이름" type="text" value={doc.name} onCommit={name => { if (name.trim()) void edit('문서 이름 변경', [{ op: 'rename_document', name }]); }} /></div>
          <div className="inspector-section quick-start"><div className="section-title">빠르게 추가</div><button onClick={() => void add('frame')}><Frame size={16} /><span>모바일 프레임</span><span>390 × 700</span></button><button onClick={() => void add('frame', { width: 1440, height: 900, name: '데스크톱 화면' })}><PanelLeftClose size={16} /><span>데스크톱 프레임</span><span>1440 × 900</span></button><button onClick={() => void add('button')}><Square size={16} /><span>기본 버튼</span><Plus size={13} /></button></div>
        </>}
          <div className="activity-section"><div className="section-title">최근 작업<span>HISTORY</span></div>{snapshot.activity.length ? snapshot.activity.slice(0, 5).map(activity => <div className="activity-row" key={activity.id}><span className={activity.actor === 'ai' ? 'actor-ai' : 'actor-human'}>{activity.actor === 'ai' ? <Sparkles size={11} /> : <MousePointer2 size={11} />}</span><span>{activity.label}</span><time>{new Date(activity.at).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })}</time></div>) : <p className="no-history">첫 번째 변경을 기다리고 있어요.</p>}</div>
        </div>
        <button className="ai-connect-card" onClick={() => setModal('mcp')}><span className="ai-connect-icon"><Sparkles size={19} /></span><span><strong>AI와 함께 디자인하기</strong><small>Copilot · Codex · MCP</small></span><ArrowUpRight size={16} /></button>
      </aside>
    </main>
    <footer className="statusbar"><div><span className="tiny-green-dot" /><span>{snapshot.dirty ? '변경 사항 있음 · 복구본 자동 보관' : snapshot.filePath ? '파일에 저장됨' : '로컬에서 작업 중'}</span></div><div><span>{selected.length ? `${selected.length}개 선택` : `${nodes.length}개 요소`}</span><span className="footer-divider">/</span><button onClick={() => setModal('shortcuts')}>단축키 <kbd>?</kbd></button><span className="version">LAYMORI 0.1</span></div></footer>
    {toast && <div className="toast" role="status"><Check size={15} />{toast}<button aria-label="알림 닫기" onClick={() => setToast('')}><X size={13} /></button></div>}
    {modal && <div className="modal-backdrop" onPointerDown={e => { if (e.target === e.currentTarget) setModal(null); }}><section className={`modal ${modal === 'mcp' ? 'mcp-modal' : ''}`} role="dialog" aria-modal="true" aria-label={modal === 'mcp' ? 'AI 연결 설정' : '단축키 안내'}><button className="modal-close icon-button" aria-label="설정 닫기" onClick={() => setModal(null)}><X size={19} /></button>{modal === 'mcp' ? <>
      <div className="modal-symbol"><Zap size={24} /></div><p className="section-kicker">YOUR CANVAS, CONNECTED.</p><h2>AI를 내 작업 공간으로.</h2><p className="modal-description">사용 중인 AI에 Laymori를 연결하세요.<br />사람과 AI가 같은 문서를 함께 편집합니다.</p>
      <div className="server-state"><div><span className={`status-dot ${mcp?.running ? 'online' : ''}`} /><strong>로컬 MCP 서버</strong><span>{mcp?.running ? '실행 중' : '중지됨'}</span></div><button className={`toggle ${mcp?.running ? 'enabled' : ''}`} aria-label="MCP 서버 켜기 또는 끄기" role="switch" aria-checked={mcp?.running ?? false} onClick={() => void run(async () => setMcp(await window.laymori.setMcpEnabled(!mcp?.running)))}><span /></button></div>
      {mcp?.error && <p className="server-error">서버를 시작하지 못했습니다: {mcp.error}</p>}
      <div className="endpoint"><span>ENDPOINT</span><code>{mcp?.url}</code></div>
      <div className="config-tabs"><button className={configTab === 'vscode' ? 'chosen' : ''} onClick={() => setConfigTab('vscode')}>VS Code · Copilot</button><button className={configTab === 'codex' ? 'chosen' : ''} onClick={() => setConfigTab('codex')}>Codex</button><button className="copy-config" onClick={() => void run(async () => { await window.laymori.copyText(config); notify('연결 설정을 복사했습니다.'); })}><Copy size={13} />설정 복사</button></div>
      <pre className="config-code">{configTab === 'vscode' ? config.replace(mcp?.token ?? '---', '<LAYMORI_TOKEN>') : config}</pre>
      <div className="token-line"><span>연결 토큰</span><code>••••••••••••••••••••••••</code><button className="button subtle" onClick={() => void run(async () => { await window.laymori.copyText(mcp?.token ?? ''); notify('연결 토큰을 복사했습니다.'); })}><Copy size={12} />복사</button></div>
      <p className="config-hint">{configTab === 'vscode' ? '설정 복사를 누르면 실제 토큰이 포함됩니다. VS Code의 .vscode/mcp.json에 추가하세요. 조직 정책에 따라 설정 위치가 다를 수 있습니다.' : '위 설정을 Codex의 config.toml에 추가하고, 복사한 토큰을 LAYMORI_MCP_TOKEN 환경 변수로 설정하세요.'}</p>
      <div className="prompt-example"><Sparkles size={15} /><div><strong>이렇게 요청해 보세요</strong><p>“Laymori의 현재 디자인을 읽고, 시작하기 버튼을 파란색으로 바꿔줘.”</p></div></div>
      <div className="mcp-footer"><ShieldCheck size={13} /><span>127.0.0.1 전용 · 토큰 인증 · 앱 종료 시 서버 종료</span><span>{mcp?.calls ?? 0} calls</span></div><p className="privacy-note">디자인 파일은 로컬에 저장됩니다. AI로 전달한 문서·미리보기는 연결한 AI의 처리 정책을 따릅니다.</p>
    </> : <><div className="modal-symbol"><MousePointer2 size={23} /></div><h2>손끝에서 시작되는 디자인.</h2><p className="modal-description">자주 쓰는 단축키</p><div className="shortcuts">{[['선택 / 캔버스 이동', 'V / H'], ['프레임 / 사각형 / 원', 'F / R / O'], ['텍스트 / 버튼', 'T / B'], ['직선 / 곡선 화살표 / 설명 상자', 'A / C / N'], ['실행 취소 / 다시 실행', 'Ctrl+Z / Ctrl+Shift+Z'], ['저장 / 다른 이름으로 저장', 'Ctrl+S / Ctrl+Shift+S'], ['복사 / 붙여넣기', 'Ctrl+C / Ctrl+V'], ['열기 / 선택 요소 복제', 'Ctrl+O / Ctrl+D'], ['요소 이동 / 크게 이동', '방향키 / Shift+방향키'], ['확대·축소 / 전체 보기', 'Ctrl+휠 / 1'], ['캔버스 이동', 'Space+드래그'], ['선택 해제 / 선택 요소 삭제', 'Esc / Delete']].map(([label, key]) => <div key={label}><span>{label}</span><kbd>{key}</kbd></div>)}</div></>}</section></div>}
  </div>;
}

function ColorRow({ label, value, onChange, disabled }: { label: string; value: string; onChange: (value: string) => void; disabled: boolean }) {
  const [draft, setDraft] = useState(value); useEffect(() => setDraft(value), [value]);
  return <div className="color-row"><input aria-label={label} type="color" value={/^#[a-f\d]{6}$/i.test(draft) ? draft : value} disabled={disabled} onChange={event => setDraft(event.target.value)} onBlur={() => { if (draft !== value) onChange(draft); }} /><input aria-label={`${label} HEX`} value={draft.toUpperCase()} disabled={disabled} maxLength={7} onChange={e => setDraft(e.target.value)} onBlur={() => { if (/^#[a-f\d]{6}$/i.test(draft)) { if (draft.toUpperCase() !== value.toUpperCase()) onChange(draft); } else setDraft(value); }} onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }} /><span className="color-opacity">100%</span><span className="color-swatch" style={{ background: draft }} /></div>;
}
