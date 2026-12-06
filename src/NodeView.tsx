import type { DesignNode } from './shared/model';
import { arrowGeometry, hasText, isArrow, textLayout } from './shared/annotations';

export function NodeView({ node: n, zoom = 1 }: { node: DesignNode; zoom?: number }) {
  const common = { fill: n.fill, stroke: n.stroke, strokeWidth: n.strokeWidth };
  const { lines, x: textX, top } = textLayout(n);
  if (isArrow(n.type)) {
    const geometry = arrowGeometry(n);
    return <>
      <path data-arrow-path="true" d={geometry.path} fill="none" stroke={n.stroke} strokeWidth={n.strokeWidth} strokeLinecap="round" />
      <polygon data-arrow-head="true" points={geometry.headPoints} fill={n.strokeWidth ? n.stroke : 'none'} />
      <path className="node-hitbox arrow-hitbox" d={geometry.path} fill="none" pointerEvents="stroke" style={{ stroke: 'transparent', strokeWidth: Math.max(12 / zoom, n.strokeWidth + 8) }} />
    </>;
  }
  return <>
    {n.type === 'ellipse' ? <ellipse cx={n.width / 2} cy={n.height / 2} rx={n.width / 2} ry={n.height / 2} {...common} /> : n.type !== 'text' && <rect width={n.width} height={n.height} rx={n.radius} {...common} />}
    {n.type === 'image' && n.imageData && <svg width={n.width} height={n.height} style={{ borderRadius: n.radius, overflow: 'hidden' }}><image width={n.width} height={n.height} href={n.imageData} preserveAspectRatio="xMidYMid slice" /></svg>}
    {hasText(n.type) && <g clipPath={n.type === 'callout' ? `url(#note-text-${n.id})` : undefined}>
      {n.type === 'callout' && <defs><clipPath id={`note-text-${n.id}`}><rect x="12" y="12" width={Math.max(1, n.width - 24)} height={Math.max(1, n.height - 24)} /></clipPath></defs>}
      <text fontFamily="Segoe UI, Malgun Gothic, sans-serif" fontSize={n.fontSize} fontWeight={n.fontWeight} fill={n.textColor} textAnchor={n.align === 'left' ? 'start' : n.align === 'center' ? 'middle' : 'end'} style={{ userSelect: 'none' }}>
      {lines.map((line, i) => <tspan key={i} x={textX} y={top + n.fontSize + i * n.fontSize * 1.4}>{line || ' '}</tspan>)}
    </text></g>}
    <rect className="node-hitbox" width={n.width} height={n.height} fill="transparent" stroke="none" />
  </>;
}
