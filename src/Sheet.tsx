import { useRef } from 'react';

/**
 * 휴대폰 아래 시트 손잡이.
 * - 누르면 다음 높이로 (작게 → 중간 → 크게 → 작게)
 * - 위아래로 끌면 손가락을 따라가다 놓은 곳에서 가장 가까운 높이로 붙음
 * snaps: 각 단계의 높이(px)를 돌려주는 함수
 */
export function SheetHandle({
  level,
  setLevel,
  snaps,
  label,
}: {
  level: number;
  setLevel: (n: number) => void;
  snaps: () => number[];
  label: string;
}) {
  const drag = useRef<{ y: number; h: number; el: HTMLElement; moved: boolean } | null>(null);

  const onDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    const el = e.currentTarget.closest('.sheet') as HTMLElement | null;
    if (!el) return;
    drag.current = { y: e.clientY, h: el.offsetHeight, el, moved: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dy = e.clientY - d.y;
    if (Math.abs(dy) > 6) d.moved = true;
    if (!d.moved) return;
    const s = snaps();
    const h = Math.min(Math.max(d.h - dy, s[0] - 20), s[s.length - 1]);
    d.el.style.transition = 'none';
    d.el.style.height = `${h}px`;
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    const s = snaps();
    if (!d.moved) {
      setLevel((level + 1) % s.length);
      return;
    }
    const h = d.el.offsetHeight;
    const dy = e.clientY - d.y;
    // 끈 방향 쪽으로 한 단계 이상 움직이게: 가장 가까운 높이, 같으면 끈 방향
    let best = 0;
    s.forEach((v, i) => {
      if (Math.abs(v - h) < Math.abs(s[best] - h)) best = i;
    });
    if (best === level && Math.abs(dy) > 40) best = Math.min(Math.max(level + (dy < 0 ? 1 : -1), 0), s.length - 1);
    d.el.style.transition = '';
    d.el.style.height = '';
    setLevel(best);
  };

  return (
    <button
      className="sheet-handle"
      aria-label={label}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      <i />
    </button>
  );
}

/** 시트 높이 단계(px): CSS와 같은 값 */
export const listSnaps = () => {
  const vh = window.innerHeight;
  return [140, Math.round(vh * 0.46), vh - 52 - 16];
};
export const detailSnaps = () => {
  const vh = window.innerHeight;
  return [Math.round(vh * 0.46), vh - 52 - 16];
};