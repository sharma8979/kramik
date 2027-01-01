'use client';
import { Minus, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from 'react';
import { distance } from '@/lib/format';
import { useT } from './providers';
import { Button } from './ui';

export interface MapPoint {
  id: string;
  lat: number;
  lng: number;
  /** Shown on the pin, and in the list next to the map. */
  n?: number;
  label: string;
  href?: string;
}
export interface Position {
  lat: number;
  lng: number;
}
const PAD = 48;
const M_LAT = 110_574;
const M_LNG = 111_320;
const RINGS = [100, 250, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000];
/** On a narrow screen the picture has fewer units, so that its text stays readable. */
const NARROW = '(max-width: 1023px)';
const useNarrow = () =>
  useSyncExternalStore(
    (cb) => {
      const m = matchMedia(NARROW);
      m.addEventListener('change', cb);
      return () => m.removeEventListener('change', cb);
    },
    () => matchMedia(NARROW).matches,
    () => false,
  );
const mid = (v: number[]) => (Math.min(...v) + Math.max(...v)) / 2;
const span = (v: number[]) => Math.max(...v) - Math.min(...v);
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Stands where a map from a maps provider will be. Directions and distances are right, but it has no streets, and it
 * says so. Nothing is loaded from elsewhere, so nobody learns where the person is.
 */
export function SketchMap({
  points,
  here,
  areas = [],
  picked,
  onPick,
  label,
}: {
  points: MapPoint[];
  /** The place the person searches from. Rings are drawn around it. */
  here?: Position | null;
  /** Names of areas, to find one's way. */
  areas?: { name: string; lat: number; lng: number }[];
  picked?: Position | null;
  /** When set, a tap or the arrow keys choose a position. */
  onPick?: (p: Position) => void;
  label: string;
}) {
  const { t } = useT();
  const svg = useRef<SVGSVGElement>(null);
  const [W, H] = useNarrow() ? [360, 340] : [640, 420];
  const [zoom, setZoom] = useState(1);
  const all: Position[] = [...points, ...(here ? [here] : []), ...(picked ? [picked] : [])];
  // While choosing, the picture must not move under the finger, so it keeps the frame it began with.
  const [first] = useState(all.length ? all : areas);
  const frame = onPick ? (first.length ? first : areas) : all;
  if (!frame.length) return <p className="text-muted-strong">{t('mapEmpty')}</p>;
  const lat0 = mid(frame.map((p) => p.lat));
  const lng0 = mid(frame.map((p) => p.lng));
  const kx = M_LNG * Math.cos((lat0 * Math.PI) / 180);
  const wide = Math.max(span(frame.map((p) => p.lng)) * kx, onPick ? 1500 : 600);
  const tall = Math.max(span(frame.map((p) => p.lat)) * M_LAT, onPick ? 1000 : 400);
  /** Pixels for one metre. */
  const k = Math.min((W - 2 * PAD) / wide, (H - 2 * PAD) / tall) * zoom;
  const x = (p: Position) => W / 2 + (p.lng - lng0) * kx * k;
  const y = (p: Position) => H / 2 - (p.lat - lat0) * M_LAT * k;
  const inside = (p: Position) => x(p) > 8 && x(p) < W - 8 && y(p) > 8 && y(p) < H - 8;
  const centre = here ?? picked;
  const rings = centre ? RINGS.filter((r) => r * k > 46 && r * k < W).slice(0, 3) : [];
  const pickAt = (e: PointerEvent) => {
    const box = svg.current!.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const py = ((e.clientY - box.top) / box.height) * H;
    onPick!({ lat: round(lat0 - (py - H / 2) / k / M_LAT), lng: round(lng0 + (px - W / 2) / k / kx) });
  };
  const nudge = (e: KeyboardEvent) => {
    const step = { ArrowUp: [1, 0], ArrowDown: [-1, 0], ArrowRight: [0, 1], ArrowLeft: [0, -1] }[e.key];
    if (!step) return;
    e.preventDefault();
    const from = picked ?? { lat: lat0, lng: lng0 };
    const m = e.shiftKey ? 100 : 10;
    onPick!({ lat: round(from.lat + (step[0]! * m) / M_LAT), lng: round(from.lng + (step[1]! * m) / kx) });
  };
  // Shops in one street would hide each other, so pins that would touch step aside a little.
  const placed: { x: number; y: number }[] = [];
  const pins = points.filter(inside).map((p) => {
    const at = { x: x(p), y: y(p) };
    for (let i = 0; i < 12 && placed.some((o) => Math.hypot(o.x - at.x, o.y - at.y) < 30); i++) {
      at.x = x(p) + 32 * Math.cos((i * Math.PI) / 3) * (1 + Math.floor(i / 6));
      at.y = y(p) + 32 * Math.sin((i * Math.PI) / 3) * (1 + Math.floor(i / 6));
    }
    placed.push(at);
    return { p, ...at };
  });
  // Area names step below a pin, and give way to each other.
  const names: { name: string; x: number; y: number; w: number }[] = [];
  for (const a of areas.filter(inside)) {
    const w = a.name.length * 7 + 8;
    const at = { name: a.name, x: Math.min(W - w / 2, Math.max(w / 2, x(a))), y: y(a), w };
    const hidden = () =>
      placed.some((p) => Math.abs(p.x - at.x) < w / 2 + 14 && Math.abs(p.y - at.y + 5) < 22);
    for (let i = 0; i < 3 && hidden(); i++) at.y += 16;
    const taken = names.some((o) => Math.abs(o.x - at.x) < (o.w + w) / 2 && Math.abs(o.y - at.y) < 16);
    if (!taken && !hidden() && at.y < H - 44) names.push(at);
  }
  /** The longest round distance that fits into a third of the picture. */
  const bar = RINGS.filter((r) => r * k <= W / 3).at(-1);
  const pin = (n: number | undefined, focus = false) => (
    <>
      <circle r={16} className={focus ? 'fill-brand' : 'fill-ink'} stroke="#fff" strokeWidth={2} />
      <text textAnchor="middle" dy="0.35em" fill="#fff" className="text-[14px] font-medium tabular-nums">
        {n ?? '•'}
      </text>
    </>
  );
  return (
    <figure>
      <div className="relative overflow-hidden rounded-xl border border-line bg-surface">
        <svg
          ref={svg}
          viewBox={`0 0 ${W} ${H}`}
          className={onPick ? 'block w-full cursor-crosshair touch-manipulation' : 'block w-full'}
          {...(onPick
            ? { role: 'application', tabIndex: 0, onPointerUp: pickAt, onKeyDown: nudge }
            : { role: 'group' })}
          aria-label={label}
        >
          {names.map((a) => (
            <text key={a.name} x={a.x} y={a.y} textAnchor="middle" className="fill-muted-strong text-[13px]">
              {a.name}
            </text>
          ))}
          {centre &&
            rings.map((r) => (
              <g key={r}>
                <circle
                  cx={x(centre)}
                  cy={y(centre)}
                  r={r * k}
                  fill="none"
                  stroke="var(--color-control)"
                  strokeDasharray="4 6"
                />
                <text
                  x={x(centre)}
                  y={y(centre) - r * k + 16}
                  textAnchor="middle"
                  className="fill-muted-strong text-[12px]"
                >
                  {distance(r)}
                </text>
              </g>
            ))}
          {here && inside(here) && (
            <g>
              <circle cx={x(here)} cy={y(here)} r={14} className="fill-brand/20" />
              <circle cx={x(here)} cy={y(here)} r={7} className="fill-brand" stroke="#fff" strokeWidth={2} />
            </g>
          )}
          {pins.map(({ p, x: px, y: py }) => (
            <g key={p.id} transform={`translate(${px} ${py})`}>
              {p.href ? (
                <Link href={p.href} aria-label={p.n ? `${p.n}. ${p.label}` : p.label}>
                  <title>{p.label}</title>
                  {pin(p.n)}
                </Link>
              ) : (
                <g role="img" aria-label={p.label}>
                  {pin(p.n)}
                </g>
              )}
            </g>
          ))}
          {picked && (
            <g transform={`translate(${x(picked)} ${y(picked)})`} pointerEvents="none">
              {pin(undefined, true)}
            </g>
          )}
          {bar && (
            <g className="fill-muted-strong">
              <path
                d={`M16 ${H - 22}v6h${bar * k}v-6`}
                fill="none"
                stroke="var(--color-control)"
                strokeWidth={2}
              />
              <text x={16 + (bar * k) / 2} y={H - 26} textAnchor="middle" className="text-[12px]">
                {distance(bar)}
              </text>
            </g>
          )}
          <text x={W - 20} y={28} textAnchor="middle" className="fill-muted-strong text-[13px]">
            {t('mapNorth')} ↑
          </text>
        </svg>
        <div className="absolute right-3 bottom-3 flex gap-2">
          <Button
            variant="secondary"
            className="size-11 px-0"
            aria-label={t('mapOut')}
            disabled={zoom <= 0.25}
            onClick={() => setZoom(zoom / 2)}
          >
            <Minus aria-hidden className="size-4" />
          </Button>
          <Button
            variant="secondary"
            className="size-11 px-0"
            aria-label={t('mapIn')}
            disabled={zoom >= 16}
            onClick={() => setZoom(zoom * 2)}
          >
            <Plus aria-hidden className="size-4" />
          </Button>
        </div>
      </div>
      <figcaption className="mt-2 text-sm text-muted-strong">
        {t('mapSketch')} {onPick && t('mapPickHint')}
      </figcaption>
    </figure>
  );
}
