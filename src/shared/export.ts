import { z } from 'zod';
import { paintOrder, validateDocument, worldPosition, type DesignDocument, type ExportOptions } from './model';
import { documentSvg } from './svg';

export const exportOptionsSchema = z.discriminatedUnion('scope', [
  z.object({ scope: z.literal('document') }).strict(),
  z.object({ scope: z.literal('selection') }).strict(),
  z.object({ scope: z.literal('area'), bounds: z.object({ x: z.number().finite().min(-100000).max(100000), y: z.number().finite().min(-100000).max(100000), width: z.number().finite().min(1).max(100000), height: z.number().finite().min(1).max(100000) }).strict() }).strict(),
]);

export function imageExport(document: DesignDocument, selection: string[], options: ExportOptions) {
  const valid = exportOptionsSchema.parse(options);
  if (valid.scope === 'selection') {
    if (!selection.length) throw new Error('내보낼 요소나 프레임을 먼저 선택해 주세요.');
    return documentSvg(document, selection);
  }
  return documentSvg(document, undefined, valid.scope === 'area' ? valid.bounds : undefined);
}

export function selectionDocument(document: DesignDocument, selection: string[]): DesignDocument {
  const selected = new Set(selection);
  const byId = new Map(document.nodes.map(n => [n.id, n]));
  const roots = document.nodes.filter(n => {
    if (!selected.has(n.id)) return false;
    let parentId = n.parentId;
    while (parentId) { if (selected.has(parentId)) return false; parentId = byId.get(parentId)?.parentId ?? null; }
    return true;
  });
  if (!roots.length) throw new Error('별도 저장할 요소나 프레임을 먼저 선택해 주세요.');
  const positions = new Map(roots.map(n => [n.id, worldPosition(n, document.nodes)]));
  const x = Math.min(...[...positions.values()].map(p => p.x));
  const y = Math.min(...[...positions.values()].map(p => p.y));
  const included = new Set(roots.map(n => n.id));
  const nodes = paintOrder(document.nodes).filter(n => {
    if (n.parentId && included.has(n.parentId)) included.add(n.id);
    return included.has(n.id);
  }).map(n => {
    const pos = positions.get(n.id);
    if (!pos) return { ...n };
    let opacity = n.opacity, parentId = n.parentId;
    while (parentId) { const parent = byId.get(parentId)!; opacity *= parent.opacity; parentId = parent.parentId; }
    return { ...n, parentId: null, x: pos.x - x, y: pos.y - y, opacity };
  });
  return validateDocument({ format: 'laymori', version: 1, id: crypto.randomUUID(), name: (roots.length === 1 ? roots[0].name : `${document.name} - 선택 항목`).slice(0, 160) || '선택 항목', revision: 0, nodes });
}
