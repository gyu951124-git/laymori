import type { DesignNode } from './model';

export interface Point { x: number; y: number }
export function isArrow(type: DesignNode['type']) { return type === 'arrow' || type === 'curved-arrow'; }
export function isAnnotation(type: DesignNode['type']) { return isArrow(type) || type === 'callout'; }
export function hasText(type: DesignNode['type']) { return type === 'text' || type === 'button' || type === 'callout'; }

export function arrowGeometry(node: DesignNode) {
  const start = { x: node.arrowStartX * node.width, y: node.arrowStartY * node.height };
  const end = { x: node.arrowEndX * node.width, y: node.arrowEndY * node.height };
  const control = { x: node.arrowControlX * node.width, y: node.arrowControlY * node.height };
  const tangent = node.type === 'curved-arrow' ? { x: end.x - control.x, y: end.y - control.y } : { x: end.x - start.x, y: end.y - start.y };
  const angle = Math.atan2(tangent.y, tangent.x);
  const length = Math.min(Math.max(8, node.strokeWidth * 4), Math.max(2, Math.hypot(end.x - start.x, end.y - start.y) * 0.45));
  const halfWidth = length * 0.45;
  const head = [
    end,
    { x: end.x - length * Math.cos(angle) + halfWidth * Math.sin(angle), y: end.y - length * Math.sin(angle) - halfWidth * Math.cos(angle) },
    { x: end.x - length * Math.cos(angle) - halfWidth * Math.sin(angle), y: end.y - length * Math.sin(angle) + halfWidth * Math.cos(angle) },
  ];
  const path = node.type === 'curved-arrow' ? `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}` : `M ${start.x} ${start.y} L ${end.x} ${end.y}`;
  return { start, end, control, head, path, headPoints: head.map(p => `${p.x},${p.y}`).join(' ') };
}

export function arrowFromPoints(node: DesignNode, start: Point, end: Point, control?: Point): DesignNode {
  const curve = control ?? { x: (start.x + end.x) / 2 + (end.y - start.y) * 0.3, y: (start.y + end.y) / 2 - (end.x - start.x) * 0.3 };
  const points = node.type === 'curved-arrow' ? [start, end, curve] : [start, end];
  const padding = Math.max(10, node.strokeWidth * 5);
  const x = Math.min(...points.map(p => p.x)) - padding, y = Math.min(...points.map(p => p.y)) - padding;
  const width = Math.max(...points.map(p => p.x)) - x + padding, height = Math.max(...points.map(p => p.y)) - y + padding;
  return { ...node, x, y, width, height, arrowStartX: (start.x - x) / width, arrowStartY: (start.y - y) / height, arrowEndX: (end.x - x) / width, arrowEndY: (end.y - y) / height, arrowControlX: node.type === 'curved-arrow' ? (curve.x - x) / width : 0.5, arrowControlY: node.type === 'curved-arrow' ? (curve.y - y) / height : 0.5 };
}

function characterWidth(character: string, fontSize: number) {
  if (/\s/.test(character)) return fontSize * 0.34;
  if (/[^\u0000-\u00ff]/.test(character)) return fontSize;
  if (/[MW@%]/.test(character)) return fontSize * 0.85;
  return fontSize * 0.57;
}

export function textLayout(node: DesignNode) {
  const inset = node.type === 'callout' ? 16 : node.type === 'button' ? 16 : 0;
  const lines: string[] = [];
  for (const paragraph of node.text.split('\n')) {
    if (node.type !== 'callout') { lines.push(paragraph); continue; }
    const available = Math.max(1, node.width - inset * 2);
    let line = '', width = 0;
    for (const character of paragraph) {
      const size = characterWidth(character, node.fontSize);
      if (line && width + size > available) { lines.push(line.trimEnd()); line = ''; width = 0; }
      if (!line && character === ' ') continue;
      line += character; width += size;
    }
    lines.push(line);
  }
  const x = node.align === 'left' ? inset : node.align === 'center' ? node.width / 2 : node.width - inset;
  const top = node.type === 'button' ? (node.height - lines.length * node.fontSize * 1.4) / 2 : node.type === 'callout' ? 16 : 0;
  return { lines, x, top, requiredHeight: lines.length * node.fontSize * 1.4 + (node.type === 'callout' ? 32 : 0) };
}

export function fitCallout(node: DesignNode): DesignNode {
  return node.type === 'callout' ? { ...node, height: Math.min(10000, Math.max(node.height, Math.ceil(textLayout(node).requiredHeight))) } : node;
}
