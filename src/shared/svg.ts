import { paintOrder, visibleNodes, worldPosition, type DesignDocument, type DesignNode } from './model';
import type { SelectionBox } from './selection';
import { arrowGeometry, hasText, isArrow, textLayout } from './annotations';

export const xml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!);

export function boundsFor(nodes: DesignNode[], all: DesignNode[]) {
  if (!nodes.length) return { x: 0, y: 0, width: 800, height: 600 };
  const positioned = nodes.map(n => {
    const pos = worldPosition(n, all);
    if (!isArrow(n.type)) return { ...pos, width: n.width, height: n.height, pad: n.strokeWidth / 2 };
    const geometry = arrowGeometry(n);
    const points = [geometry.start, geometry.end, geometry.control, ...geometry.head];
    const x = Math.min(0, ...points.map(p => p.x)), y = Math.min(0, ...points.map(p => p.y));
    return { x: pos.x + x, y: pos.y + y, width: Math.max(n.width, ...points.map(p => p.x)) - x, height: Math.max(n.height, ...points.map(p => p.y)) - y, pad: n.strokeWidth / 2 };
  });
  const x = Math.min(...positioned.map(n => n.x - n.pad));
  const y = Math.min(...positioned.map(n => n.y - n.pad));
  return { x, y, width: Math.max(...positioned.map(n => n.x + n.width + n.pad)) - x, height: Math.max(...positioned.map(n => n.y + n.height + n.pad)) - y };
}

export function documentSvg(document: DesignDocument, nodeId?: string | string[], area?: SelectionBox) {
  let nodes = visibleNodes(paintOrder(document.nodes));
  let selectedRoots: DesignNode[] | null = null;
  if (nodeId) {
    const ids = typeof nodeId === 'string' ? [nodeId] : nodeId;
    if (!ids.length || ids.some(id => !document.nodes.some(n => n.id === id))) throw new Error('내보낼 요소를 찾을 수 없습니다.');
    const selectedIds = new Set(ids);
    selectedRoots = nodes.filter(n => {
      if (!selectedIds.has(n.id)) return false;
      let parentId = n.parentId;
      while (parentId) { if (selectedIds.has(parentId)) return false; parentId = document.nodes.find(p => p.id === parentId)?.parentId ?? null; }
      return true;
    });
    if (!selectedRoots.length) throw new Error('선택 항목이 숨겨져 있습니다. 표시한 뒤 내보내 주세요.');
    const included = new Set(ids);
    let changed = true;
    while (changed) { changed = false; for (const n of document.nodes) if (n.parentId && included.has(n.parentId) && !included.has(n.id)) { included.add(n.id); changed = true; } }
    nodes = nodes.filter(n => included.has(n.id));
  }
  const bounds = area ?? boundsFor(selectedRoots ?? nodes.filter(n => !n.parentId), document.nodes);
  nodes = nodes.filter(n => {
    const box = boundsFor([n], document.nodes);
    return box.x < bounds.x + bounds.width && box.x + box.width > bounds.x && box.y < bounds.y + bounds.height && box.y + box.height > bounds.y;
  });
  const elements = nodes.map(n => {
    const { x, y } = worldPosition(n, document.nodes);
    const common = `fill="${n.fill}" stroke="${n.stroke}" stroke-width="${n.strokeWidth}"`;
    let body = '';
    if (isArrow(n.type)) {
      const geometry = arrowGeometry(n);
      body = `<path d="${geometry.path}" fill="none" stroke="${n.stroke}" stroke-width="${n.strokeWidth}" stroke-linecap="round"/><polygon points="${geometry.headPoints}" fill="${n.strokeWidth ? n.stroke : 'none'}"/>`;
    }
    else if (n.type === 'ellipse') body = `<ellipse cx="${n.width / 2}" cy="${n.height / 2}" rx="${n.width / 2}" ry="${n.height / 2}" ${common}/>`;
    else if (n.type === 'image') body = `<rect width="${n.width}" height="${n.height}" rx="${n.radius}" ${common}/>${n.imageData ? `<image width="${n.width}" height="${n.height}" href="${xml(n.imageData)}" preserveAspectRatio="xMidYMid slice"/>` : ''}`;
    else if (n.type !== 'text') body = `<rect width="${n.width}" height="${n.height}" rx="${n.radius}" ${common}/>`;
    if (hasText(n.type)) {
      const { lines, x: tx, top } = textLayout(n);
      const anchor = n.align === 'left' ? 'start' : n.align === 'center' ? 'middle' : 'end';
      const noteClip = xml(`note-text-${n.id}`);
      if (n.type === 'callout') body += `<defs><clipPath id="${noteClip}"><rect x="12" y="12" width="${Math.max(1, n.width - 24)}" height="${Math.max(1, n.height - 24)}"/></clipPath></defs>`;
      body += `<text ${n.type === 'callout' ? `clip-path="url(#${noteClip})"` : ''} font-family="Segoe UI, Malgun Gothic, sans-serif" font-size="${n.fontSize}" font-weight="${n.fontWeight}" fill="${n.textColor}" text-anchor="${anchor}">${lines.map((line, i) => `<tspan x="${tx}" y="${top + n.fontSize + i * n.fontSize * 1.4}">${xml(line)}</tspan>`).join('')}</text>`;
    }
    let opacity = n.opacity;
    let parentId = n.parentId;
    const clips: string[] = [];
    while (parentId) {
      const parent = document.nodes.find(p => p.id === parentId)!;
      opacity *= parent.opacity;
      const pp = worldPosition(parent, document.nodes);
      clips.push(`<clipPath id="${xml(`clip-${n.id}-${parent.id}`)}"><rect x="${pp.x - x}" y="${pp.y - y}" width="${parent.width}" height="${parent.height}" rx="${parent.radius}"/></clipPath>`);
      parentId = parent.parentId;
    }
    // Nested clip wrappers keep children within every ancestor frame.
    let result = `<g opacity="${opacity}">${body}</g>`;
    parentId = n.parentId;
    while (parentId) { const p = document.nodes.find(p => p.id === parentId)!; result = `<g clip-path="url(#${xml(`clip-${n.id}-${p.id}`)})">${result}</g>`; parentId = p.parentId; }
    return `<g transform="translate(${x} ${y})"><defs>${clips.join('')}</defs>${result}</g>`;
  }).join('');
  return { svg: `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${bounds.width}" height="${bounds.height}" viewBox="${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}">${elements}</svg>`, bounds };
}
