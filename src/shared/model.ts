import { z } from 'zod';

export const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const coordinate = z.number().finite().min(-100000).max(100000);
const dimension = z.number().finite().min(1).max(10000);
export const nodeSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,119}$/),
  type: z.enum(['frame', 'rectangle', 'ellipse', 'text', 'button', 'image', 'arrow', 'curved-arrow', 'callout']),
  name: z.string().max(160),
  parentId: z.string().nullable(),
  x: coordinate, y: coordinate, width: dimension, height: dimension,
  fill: colorSchema, stroke: colorSchema, strokeWidth: z.number().min(0).max(100),
  radius: z.number().min(0).max(5000), opacity: z.number().min(0).max(1),
  text: z.string().max(20000), fontSize: z.number().min(1).max(500),
  fontWeight: z.enum(['400', '500', '600', '700']),
  textColor: colorSchema, align: z.enum(['left', 'center', 'right']),
  visible: z.boolean(), locked: z.boolean(),
  arrowStartX: z.number().min(0).max(1).default(0.06), arrowStartY: z.number().min(0).max(1).default(0.65),
  arrowEndX: z.number().min(0).max(1).default(0.94), arrowEndY: z.number().min(0).max(1).default(0.65),
  arrowControlX: z.number().min(0).max(1).default(0.5), arrowControlY: z.number().min(0).max(1).default(0.08),
  imageData: z.string().max(12_000_000).refine(value => value === '' || /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value), 'Only embedded PNG, JPEG, or WebP images are allowed'),
}).strict();
export type DesignNode = z.infer<typeof nodeSchema>;
export const nodePatchSchema = nodeSchema.omit({ id: true }).partial();
export const documentSchema = z.object({
  format: z.literal('laymori'), version: z.literal(1),
  id: z.string().min(1).max(120), name: z.string().min(1).max(160),
  revision: z.number().int().nonnegative(),
  nodes: z.array(nodeSchema).max(3000),
}).strict();
export type DesignDocument = z.infer<typeof documentSchema>;
export const operationSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), node: nodeSchema }).strict(),
  z.object({ op: z.literal('update'), id: z.string(), patch: nodePatchSchema }).strict(),
  z.object({ op: z.literal('delete'), id: z.string() }).strict(),
  z.object({ op: z.literal('rename_document'), name: z.string().min(1).max(160) }).strict(),
]);
export type Operation = z.infer<typeof operationSchema>;
export interface EditRequest { expectedRevision: number; label: string; operations: Operation[] }
export interface Activity { id: number; actor: 'human' | 'ai'; label: string; at: string }
export interface Snapshot {
  document: DesignDocument; selection: string[]; canUndo: boolean; canRedo: boolean;
  dirty: boolean; filePath: string | null; activity: Activity[];
}
export interface McpStatus { running: boolean; url: string; token: string; error: string | null; calls: number; lastCall: string | null }
export type ExportOptions = { scope: 'document' } | { scope: 'selection' } | { scope: 'area'; bounds: { x: number; y: number; width: number; height: number } };
export interface LaymoriAPI {
  getSnapshot(): Promise<Snapshot>;
  edit(request: EditRequest): Promise<Snapshot>;
  select(ids: string[]): Promise<void>;
  undo(): Promise<Snapshot>; redo(): Promise<Snapshot>;
  newDocument(): Promise<Snapshot>; openDocument(): Promise<Snapshot | null>;
  saveDocument(saveAs?: boolean): Promise<Snapshot | null>;
  exportImage(format: 'svg' | 'png', options?: ExportOptions): Promise<boolean>;
  saveSelection(): Promise<boolean>;
  importImage(): Promise<DesignNode | null>;
  getMcpStatus(): Promise<McpStatus>;
  setMcpEnabled(enabled: boolean): Promise<McpStatus>;
  copyText(text: string): Promise<void>;
  copySelection(): Promise<number>;
  pasteSelection(): Promise<Snapshot | null>;
  onSnapshot(callback: (snapshot: Snapshot) => void): () => void;
  onMcpStatus(callback: (status: McpStatus) => void): () => void;
}

export function createNode(type: DesignNode['type'], patch: Partial<DesignNode> = {}): DesignNode {
  const arrow = type === 'arrow' || type === 'curved-arrow';
  return nodeSchema.parse({
    id: crypto.randomUUID(), type, name: ({ frame: '프레임', rectangle: '사각형', ellipse: '원', text: '텍스트', button: '버튼', image: '이미지', arrow: '직선 화살표', 'curved-arrow': '곡선 화살표', callout: '설명 상자' })[type],
    parentId: null, x: 80, y: 80,
    width: type === 'frame' ? 390 : type === 'text' ? 240 : type === 'callout' ? 270 : arrow ? 200 : 160,
    height: type === 'frame' ? 700 : type === 'text' ? 42 : type === 'button' ? 48 : type === 'callout' ? 140 : arrow ? 96 : 120,
    fill: type === 'frame' || type === 'text' ? '#FFFFFF' : type === 'callout' ? '#FFF8DF' : '#4F46E5',
    stroke: arrow ? '#8B78C8' : type === 'callout' ? '#DCC98A' : '#D8DCE5', strokeWidth: arrow ? 2.5 : type === 'callout' ? 1 : 0,
    radius: type === 'button' || type === 'callout' ? 12 : type === 'rectangle' ? 16 : 0, opacity: 1,
    text: type === 'text' ? '새로운 아이디어' : type === 'button' ? '시작하기' : type === 'callout' ? '기능 설명을 입력하세요.\n입력 조건과 예외 상황을 적어 주세요.' : '',
    fontSize: type === 'text' ? 24 : 14, fontWeight: type === 'callout' ? '400' : '500', textColor: type === 'button' ? '#FFFFFF' : type === 'callout' ? '#756134' : '#202434',
    align: type === 'button' ? 'center' : 'left', visible: true, locked: false, imageData: '',
    ...patch,
  });
}

export function validateDocument(value: unknown): DesignDocument {
  const doc = documentSchema.parse(value);
  const byId = new Map(doc.nodes.map(n => [n.id, n]));
  if (byId.size !== doc.nodes.length) throw new Error('요소 ID가 중복되었습니다.');
  for (const node of doc.nodes) {
    const visited = new Set([node.id]);
    let parentId = node.parentId;
    while (parentId) {
      if (visited.has(parentId)) throw new Error('요소 계층이 순환합니다.');
      visited.add(parentId);
      const parent = byId.get(parentId);
      if (!parent || parent.type !== 'frame') throw new Error('부모는 존재하는 프레임이어야 합니다.');
      parentId = parent.parentId;
    }
  }
  return doc;
}

export function worldPosition(node: DesignNode, nodes: DesignNode[]): { x: number; y: number } {
  let x = node.x, y = node.y, parentId = node.parentId;
  while (parentId) {
    const parent = nodes.find(n => n.id === parentId);
    if (!parent) break;
    x += parent.x; y += parent.y; parentId = parent.parentId;
  }
  return { x, y };
}

export function visibleNodes(nodes: DesignNode[]): DesignNode[] {
  return nodes.filter(n => {
    if (!n.visible) return false;
    let parentId = n.parentId;
    while (parentId) {
      const p = nodes.find(other => other.id === parentId);
      if (!p || !p.visible) return false;
      parentId = p.parentId;
    }
    return true;
  });
}

export function paintOrder(nodes: DesignNode[], parentId: string | null = null): DesignNode[] {
  return nodes.filter(n => n.parentId === parentId).flatMap(n => [n, ...paintOrder(nodes, n.id)]);
}
