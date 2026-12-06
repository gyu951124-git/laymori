import { visibleNodes, worldPosition, type DesignNode } from './model';

export interface SelectionBox { x: number; y: number; width: number; height: number }

export function selectionBox(start: { x: number; y: number }, end: { x: number; y: number }): SelectionBox {
  return { x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) };
}

export function nodesInSelectionBox(nodes: DesignNode[], box: SelectionBox, scopeId: string | null = null): string[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const candidates = visibleNodes(nodes).filter(node => {
    let current: DesignNode | undefined = node;
    let inScope = scopeId === null;
    if (node.id === scopeId) return false;
    while (current) {
      if (current.locked) return false;
      if (current.parentId === scopeId) inScope = true;
      current = current.parentId ? byId.get(current.parentId) : undefined;
    }
    if (!inScope) return false;
    const position = worldPosition(node, nodes);
    const pad = node.strokeWidth / 2;
    const epsilon = 0.001;
    return position.x - pad >= box.x - epsilon && position.y - pad >= box.y - epsilon
      && position.x + node.width + pad <= box.x + box.width + epsilon
      && position.y + node.height + pad <= box.y + box.height + epsilon;
  });
  const candidateIds = new Set(candidates.map(node => node.id));
  // Selecting a whole frame already includes its contents when moving or copying.
  return candidates.filter(node => {
    let parentId = node.parentId;
    while (parentId) { if (candidateIds.has(parentId)) return false; parentId = byId.get(parentId)?.parentId ?? null; }
    return true;
  }).map(node => node.id);
}
