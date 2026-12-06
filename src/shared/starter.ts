import { createNode, type DesignDocument } from './model';

export function starterDocument(): DesignDocument {
  const frame = createNode('frame', { id: 'frame-welcome', name: '시작 화면', x: 120, y: 90, width: 390, height: 710, radius: 24, fill: '#FFFFFF' });
  const add = (type: Parameters<typeof createNode>[0], patch: Parameters<typeof createNode>[1]) => createNode(type, { parentId: frame.id, ...patch });
  return {
    format: 'laymori', version: 1, id: crypto.randomUUID(), name: '나의 첫 번째 디자인', revision: 0,
    nodes: [frame,
      add('text', { id: 'brand', name: '브랜드', x: 30, y: 30, width: 180, height: 25, text: 'morrow', fontSize: 22, fontWeight: '700', textColor: '#252339' }),
      add('rectangle', { id: 'hero-bg', name: '히어로 배경', x: 24, y: 90, width: 342, height: 246, radius: 20, fill: '#F0EEFF' }),
      add('ellipse', { id: 'hero-orb', name: '오브제 / 보라', x: 115, y: 124, width: 160, height: 160, fill: '#7060DF' }),
      add('ellipse', { id: 'hero-orb-small', name: '오브제 / 라임', x: 234, y: 220, width: 66, height: 66, fill: '#D9F298' }),
      add('rectangle', { id: 'hero-card', name: '오브제 / 카드', x: 72, y: 202, width: 145, height: 92, fill: '#FFFFFF', radius: 16 }),
      add('text', { id: 'hero-mark', name: '카드 메시지', x: 89, y: 221, width: 112, height: 45, text: 'a little\nbetter, daily.', fontSize: 16, fontWeight: '600', textColor: '#5444B8' }),
      add('text', { id: 'eyebrow', name: '작은 제목', x: 30, y: 369, width: 300, height: 20, text: 'MAKE ROOM FOR YOU', fontSize: 11, fontWeight: '700', textColor: '#7564CF' }),
      add('text', { id: 'headline', name: '메인 제목', x: 30, y: 402, width: 330, height: 90, text: '작은 시작이 만드는\n더 나은 내일', fontSize: 30, fontWeight: '700', textColor: '#262336' }),
      add('text', { id: 'description', name: '설명', x: 30, y: 502, width: 330, height: 55, text: '당신만의 속도로, 일상의 새로운 가능성을\n발견해 보세요.', fontSize: 14, textColor: '#83818F' }),
      add('button', { id: 'start-button', name: '시작하기 버튼', x: 30, y: 591, width: 330, height: 52, text: '나의 여정 시작하기  →', fill: '#7160D8', radius: 14, fontWeight: '600' }),
      add('text', { id: 'footer', name: '하단 안내', x: 30, y: 660, width: 330, height: 20, text: '작은 변화, 새로운 가능성', fontSize: 11, textColor: '#A4A1B1', align: 'center' }),
    ],
  };
}
