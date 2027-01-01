'use client';
import { useRef, useState, type KeyboardEvent } from 'react';
import { useT } from './providers';
import { card, cn } from './ui';

export interface Bar {
  key: string;
  /** In full, for the tooltip, the table and screen readers. */
  label: string;
  /** On the axis. */
  short: string;
  value: number;
  /** More about this bar, shown after the value. */
  note?: string;
}
const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 20_000, 50_000];
/** Round numbers only, and never more than four lines. */
export function scale(max: number) {
  const step = STEPS.find((s) => max <= s * 4) ?? Math.ceil(max / 40_000) * 10_000;
  const lines = Math.max(1, Math.ceil(max / step));
  return { top: lines * step, ticks: Array.from({ length: lines + 1 }, (_, i) => i * step) };
}

/**
 * One series as columns. Every value is also in the table below, so nothing depends on seeing colours or on hovering.
 * The whole chart is one stop for the Tab key; the arrow keys move between the columns.
 */
export function Columns({ title, unit, bars }: { title: string; unit: string; bars: Bar[] }) {
  const { t } = useT();
  const [at, setAt] = useState<number | null>(null);
  const [stop, setStop] = useState(0);
  const plot = useRef<HTMLDivElement>(null);
  const max = Math.max(0, ...bars.map((b) => b.value));
  const { top, ticks } = scale(max);
  const every = Math.ceil(bars.length / 7);
  const highest = max > 0 ? bars.findIndex((b) => b.value === max) : -1;
  const n = bars.length;
  const tab = Math.min(stop, n - 1);
  const shown = at === null ? undefined : bars[at];
  if (!max)
    return (
      <figure className={cn(card, 'min-w-0 p-5 sm:p-6')}>
        <figcaption className="font-medium">{title}</figcaption>
        <p className="mt-2 text-muted-strong">{t('nothingYet')}</p>
      </figure>
    );
  const move = (e: KeyboardEvent) => {
    const to = { ArrowLeft: tab - 1, ArrowRight: tab + 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined || to < 0 || to >= n) return;
    e.preventDefault();
    setStop(to);
    plot.current?.querySelectorAll('button')[to]?.focus();
  };
  return (
    <figure className={cn(card, 'min-w-0 p-5 sm:p-6')}>
      <figcaption className="font-medium">
        {title} <span className="text-sm font-normal text-muted-strong">({unit})</span>
      </figcaption>
      <div className="mt-7 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        <div aria-hidden className="relative h-40 w-8 text-right text-xs text-muted-strong tabular-nums">
          {ticks.map((v) => (
            <span
              key={v}
              style={{ bottom: `${(v / top) * 100}%` }}
              className="absolute right-0 translate-y-1/2"
            >
              {v}
            </span>
          ))}
        </div>
        <div ref={plot} className="relative h-40" onPointerLeave={() => setAt(null)}>
          {ticks.map((v) => (
            <span
              key={v}
              aria-hidden
              style={{ bottom: `${(v / top) * 100}%` }}
              className={cn('absolute inset-x-0 border-t border-line', !v && 'border-control')}
            />
          ))}
          <div role="group" aria-label={title} className="absolute inset-0 flex" onKeyDown={move}>
            {bars.map((b, i) => (
              <button
                key={b.key}
                type="button"
                tabIndex={i === tab ? 0 : -1}
                aria-label={[`${b.label}: ${b.value}`, b.note].filter(Boolean).join(', ')}
                onPointerEnter={() => setAt(i)}
                onFocus={() => {
                  setAt(i);
                  setStop(i);
                }}
                onBlur={() => setAt(null)}
                className="group flex h-full min-w-0 flex-1 cursor-default flex-col items-center justify-end px-px focus-visible:-outline-offset-2"
              >
                {i === highest && at === null && (
                  <span aria-hidden className="text-xs font-medium tabular-nums">
                    {b.value}
                  </span>
                )}
                <span
                  aria-hidden
                  style={{ height: `${(b.value / top) * 100}%` }}
                  className="block w-full max-w-6 shrink-0 rounded-t bg-brand group-hover:bg-brand-dark"
                />
              </button>
            ))}
          </div>
          {shown && at !== null && (
            <p
              aria-hidden
              style={{ left: `${((at + 0.5) / n) * 100}%`, bottom: `${(shown.value / top) * 100}%` }}
              className={cn(
                'pointer-events-none absolute z-10 mb-2 rounded-lg bg-ink px-3 py-1.5 text-sm whitespace-nowrap text-white',
                at / n < 0.25
                  ? '-translate-x-4'
                  : at / n > 0.75
                    ? '-translate-x-[calc(100%-1rem)]'
                    : '-translate-x-1/2',
              )}
            >
              <strong className="font-medium tabular-nums">{shown.value}</strong> {shown.label}
              {shown.note && <span className="block text-line">{shown.note}</span>}
            </p>
          )}
        </div>
        <span />
        <div aria-hidden className="mt-1.5 flex h-5 text-xs text-muted-strong tabular-nums">
          {bars.map((b, i) => (
            <span key={b.key} className="relative min-w-0 flex-1">
              {i % every === 0 && (every === 1 || i + every / 2 <= n) && (
                <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap">{b.short}</span>
              )}
            </span>
          ))}
        </div>
      </div>
      <details className="mt-2 text-sm">
        <summary className="inline-flex min-h-11 cursor-pointer items-center text-muted-strong underline underline-offset-4">
          {t('chartTable')}
          <span className="sr-only">: {title}</span>
        </summary>
        <div className="max-h-72 overflow-y-auto" tabIndex={0} role="group" aria-label={title}>
          <table className="w-full max-w-md text-left">
            <tbody className="divide-y divide-line border-y border-line">
              {bars.map((b) => (
                <tr key={b.key}>
                  <th scope="row" className="py-2 pr-4 font-normal">
                    {b.label}
                  </th>
                  <td className="py-2 text-right tabular-nums">{b.value}</td>
                  <td className="py-2 pl-4 text-muted-strong">{b.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

const TILE = { warn: 'text-warn-ink', brand: 'text-brand-dark', ok: 'text-ok-ink' };
/** A few headline numbers in one row. */
export function Tiles({
  items,
}: {
  items: { label: string; value: string | number; note?: string; tone?: keyof typeof TILE }[];
}) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
      {items.map((i) => (
        <div key={i.label} className="flex min-w-0 flex-col rounded-xl border border-line bg-white p-4">
          <dt className="text-sm text-muted-strong">{i.label}</dt>
          <dd className={cn('figures pt-1 text-xl break-words sm:text-2xl', i.tone && TILE[i.tone])}>
            {i.value}
          </dd>
          {i.note && <dd className="text-sm text-muted-strong tabular-nums">{i.note}</dd>}
        </div>
      ))}
    </dl>
  );
}
/** A wide table scrolls inside its own box, never the page. */
export function Table({
  label,
  head,
  rows,
  numeric = [],
}: {
  label: string;
  head: string[];
  rows: { key: string; cells: React.ReactNode[] }[];
  /** Columns with numbers, which line up on the right. */
  numeric?: number[];
}) {
  const { t } = useT();
  if (!rows.length) return <p className="text-muted-strong">{t('nothingYet')}</p>;
  const side = (i: number) => (numeric.includes(i) ? 'text-right tabular-nums' : 'text-left');
  return (
    <div className="overflow-x-auto" tabIndex={0} role="group" aria-label={label}>
      <table className={cn('w-full text-[15px]', head.length > 3 && 'min-w-xl')}>
        <thead className="border-b border-line text-sm text-muted-strong">
          <tr>
            {head.map((h, i) => (
              <th key={h} scope="col" className={cn('py-3 pr-6 font-medium last:pr-0', side(i))}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) => (
                <td key={i} className={cn('py-3 pr-6 align-top last:pr-0', side(i))}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
