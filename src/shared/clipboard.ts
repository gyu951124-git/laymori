import { z } from 'zod';
import { nodeSchema, paintOrder, validateDocument, worldPosition, type DesignDocument, type DesignNode, type Operation } from './model';

export const fragmentSchema = z.object({
  format: z.literal('laymori-clipboard'), version: z.literal(1),
  id: z.string().uuid(), sourceDocumentId: z.string().min(1).max(120),
  roots: z.array(z.object({ id: z.string(), parentId: z.string().nullable() }).strict()).min(1).max(500),
  nodes: z.array(nodeSchema).min(1).max(500),
}).strict();
export type DesignFragment = z.infer<typeof fragmentSchema>;

export function validateFragment(value: unknown): DesignFragment {
  const fragment = fragmentSchema.parse(value);
  validateDocument({ format: 'laymori', version: 1, id: fragment.id, name: 'Clipboard', revision: 0, nodes: fragment.nodes });
  const roots = fragment.nodes.filter(n => !n.parentId);
  const rootIds = new Set(fragment.roots.map(r => r.id));
  if (rootIds.size !== fragment.roots.length || roots.length !== rootIds.size || roots.some(n => !rootIds.has(n.id))) throw new Error('복사한 요소의 계층 정보가 올바르지 않습니다.');
  return fragment;
}

export function copyFragment(document: DesignDocument, selection: string[]): DesignFragment | null {
  const selected = new Set(selection);
  const byId = new Map(document.nodes.map(n => [n.id, n]));
  const roots = document.nodes.filter(n => {
    if (!selected.has(n.id)) return false;
    let parentId = n.parentId;
    while (parentId) { if (selected.has(parentId)) return false; parentId = byId.get(parentId)?.parentId ?? null; }
    return true;
  });
  if (!roots.length) return null;
  const included = new Set(roots.map(n => n.id));
  const rootIds = new Set(included);
  const nodes = paintOrder(document.nodes).filter(n => {
    if (n.parentId && included.has(n.parentId)) included.add(n.id);
    return included.has(n.id);
  }).map(n => rootIds.has(n.id) ? { ...n, ...worldPosition(n, document.nodes), parentId: null } : { ...n });
  if (nodes.length > 500) throw new Error('한 번에 최대 500개 요소까지 복사할 수 있습니다.');
  return validateFragment({ format: 'laymori-clipboard', version: 1, id: crypto.randomUUID(), sourceDocumentId: document.id, roots: roots.map(n => ({ id: n.id, parentId: n.parentId })), nodes });
}

export function planPaste(fragment: DesignFragment, document: DesignDocument, selection: string[], offset = 24): { operations: Operation[]; selectedIds: string[] } {
  const valid = validateFragment(fragment);
  const byId = new Map(valid.nodes.map(n => [n.id, n]));
  const rootIds = new Set(valid.roots.map(r => r.id));
  const ids = new Map(valid.nodes.map(n => [n.id, crypto.randomUUID()]));
  const chosen = selection.length === 1 ? document.nodes.find(n => n.id === selection[0] && n.type === 'frame') : undefined;
  // Whole frames are pasted beside the source rather than nested into themselves.
  const target = chosen && valid.roots.every(r => byId.get(r.id)!.type !== 'frame') ? chosen : undefined;
  const originX = Math.min(...valid.roots.map(r => byId.get(r.id)!.x));
  const originY = Math.min(...valid.roots.map(r => byId.get(r.id)!.y));
  const originalParents = new Map(valid.roots.map(r => [r.id, r.parentId]));
  const copies = paintOrder(valid.nodes).map(node => {
    if (!rootIds.has(node.id)) return { ...node, id: ids.get(node.id)!, parentId: ids.get(node.parentId!)! };
    const sourceParentId = originalParents.get(node.id);
    const originalParent = valid.sourceDocumentId === document.id ? document.nodes.find(n => n.id === sourceParentId && n.type === 'frame') : undefined;
    const parent = target ?? originalParent;
    const position = parent ? worldPosition(parent, document.nodes) : { x: 0, y: 0 };
    return {
      ...node, id: ids.get(node.id)!, parentId: parent?.id ?? null,
      name: `${node.name.slice(0, 157)} 복사`, locked: false,
      x: target ? node.x - originX + offset : node.x - position.x + offset,
      y: target ? node.y - originY + offset : node.y - position.y + offset,
    };
  });
  return { operations: copies.map(node => ({ op: 'add', node })), selectedIds: valid.roots.map(r => ids.get(r.id)!) };
}
