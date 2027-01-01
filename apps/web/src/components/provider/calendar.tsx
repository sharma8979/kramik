'use client';
import type { CalendarView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { addDays, clock, dayKey, dayText, hourText } from '@/lib/format';
import { useServerNow } from '@/lib/hooks';
import { pollEvery, useLive } from '@/lib/live';
import { useT } from '../providers';
import { Button, buttonClass, cn, Failure, Select, Skeleton } from '../ui';

const HOUR = 56;
type Item = CalendarView['items'][number];
interface Lane {
  key: string;
  title: string;
  day: string;
  resourceId: string;
}
/** Minutes after midnight on the shop's clock. */
const minuteOf = (iso: string, timeZone: string) => {
  const [h, m] = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone,
  })
    .format(new Date(iso))
    .split(':')
    .map(Number);
  return h! * 60 + m!;
};

function Lanes({
  c,
  lanes,
  branchId,
  now,
}: {
  c: CalendarView;
  lanes: Lane[];
  branchId: string;
  now: number;
}) {
  const { t, lang } = useT();
  const tz = c.timezone;
  /** Minutes since the day began. Past midnight they count on, as far as the shop's working day lasts. */
  const since = (iso: string, day: string) =>
    (Date.parse(dayKey(iso, tz)) - Date.parse(day)) / 60_000 + minuteOf(iso, tz);
  /** The part of a period inside one working day. A period may start before it or end after it. */
  const within = (x: { startAt: string; endAt: string }, day: string) => {
    const top = Math.max(since(x.startAt, day), c.dayEndsMin);
    const bottom = Math.min(since(x.endAt, day), 1440 + c.dayEndsMin);
    return top < bottom ? { top, bottom } : null;
  };
  const working = (l: Lane) =>
    c.working.flatMap((w) => (w.resourceId === l.resourceId ? (within(w, l.day) ?? []) : []));
  const items = (l: Lane) =>
    c.items.flatMap((i) => {
      const box = i.resourceId === l.resourceId && within(i, l.day);
      return box ? [{ i, box }] : [];
    });
  const all = lanes.flatMap((l) => [...working(l), ...items(l).map((x) => x.box)]);
  const first = all.length ? Math.floor(Math.min(...all.map((w) => w.top)) / 60) : 9;
  const last = all.length ? Math.ceil(Math.max(...all.map((w) => w.bottom)) / 60) : 18;
  const y = (m: number) => ((m - first * 60) / 60) * HOUR;
  const today = dayKey(now - c.dayEndsMin * 60_000, tz);
  const nowAt = y(since(new Date(now).toISOString(), today));
  const showsNow = nowAt >= 0 && nowAt <= (last - first) * HOUR && lanes.some((l) => l.day === today);
  // Opens at the current time, then leaves the position to the reader.
  const box = useRef<HTMLDivElement>(null);
  const start = useRef(0);
  useEffect(() => {
    start.current = showsNow ? Math.max(0, nowAt - HOUR) : 0;
  });
  useEffect(() => {
    if (box.current) box.current.scrollTop = start.current;
  }, [c.from, c.days]);
  const text = (i: Item) =>
    i.kind === 'TIME_OFF'
      ? t('timeOffLabel')
      : i.kind === 'HOLD'
        ? t('held')
        : [t('tokenNo', { n: i.token ?? '' }), i.customer].filter(Boolean).join(' · ');
  return (
    // Focusable so that people using only a keyboard can scroll it.
    <div
      ref={box}
      tabIndex={0}
      role="region"
      aria-label={t('calendar')}
      className="relative max-h-[75dvh] overflow-auto rounded-xl border border-line"
    >
      <div className="flex min-w-max">
        <div aria-hidden className="sticky left-0 z-20 w-16 shrink-0 border-r border-line bg-white">
          <div className="sticky top-0 h-12 border-b border-line bg-white" />
          {Array.from({ length: last - first }, (_, i) => (
            <div key={i} style={{ height: HOUR }} className="px-2 text-xs text-muted-strong tabular-nums">
              {hourText(first + i, lang)}
            </div>
          ))}
        </div>
        {lanes.map((l) => {
          const open = working(l);
          return (
            <section
              key={l.key}
              aria-label={l.title}
              className="w-44 shrink-0 flex-1 border-r border-line last:border-r-0"
            >
              <h3 className="sticky top-0 z-10 flex h-12 items-center border-b border-line bg-white px-3 font-medium">
                <span className="truncate">{l.title}</span>
              </h3>
              <div className="relative bg-surface" style={{ height: (last - first) * HOUR }}>
                {open.map((w) => (
                  <div
                    key={w.top}
                    aria-hidden
                    className="absolute inset-x-0 bg-white"
                    style={{ top: y(w.top), height: y(w.bottom) - y(w.top) }}
                  />
                ))}
                {Array.from({ length: last - first - 1 }, (_, i) => (
                  <div
                    key={i}
                    aria-hidden
                    className="absolute inset-x-0 border-t border-line"
                    style={{ top: (i + 1) * HOUR }}
                  />
                ))}
                {showsNow && l.day === today && (
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 z-[1] border-t-2 border-bad"
                    style={{ top: nowAt }}
                  />
                )}
                {!open.length && (
                  <p className="absolute top-3 px-3 text-sm text-muted-strong">{t('notWorkingDay')}</p>
                )}
                <ul>
                  {items(l).map(({ i, box }) => {
                    const style = {
                      top: y(box.top) + 1,
                      height: Math.max(24, y(box.bottom) - y(box.top) - 2),
                    };
                    const box1 = cn(
                      'absolute inset-x-1 overflow-hidden rounded-md px-2 py-0.5 text-sm leading-snug',
                      i.kind === 'BOOKING'
                        ? 'bg-brand text-white hover:bg-brand-dark'
                        : i.kind === 'HOLD'
                          ? 'border border-dashed border-brand bg-brand-soft text-brand-dark'
                          : 'bg-line text-ink',
                    );
                    const label = `${clock(i.startAt, lang, tz)} ${text(i)}`;
                    return (
                      <li key={`${i.kind}${i.startAt}${i.bookingId}`}>
                        {i.bookingId ? (
                          <Link
                            className={box1}
                            style={style}
                            href={`/provider/branches/${branchId}/queue${l.day === c.today ? '' : `?date=${l.day}`}`}
                          >
                            {label}
                          </Link>
                        ) : (
                          <div className={box1} style={style}>
                            {label}
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

export function Calendar({ branchId }: { branchId: string }) {
  const { t, lang } = useT();
  const [from, setFrom] = useState('');
  const [week, setWeek] = useState(false);
  const [who, setWho] = useState('');
  const [live, setLive] = useState(false);
  const days = week ? 7 : 1;
  const q = useQuery({
    queryKey: ['calendar', branchId, from, days],
    queryFn: () =>
      api<CalendarView>(
        `/provider/branches/${branchId}/calendar?${new URLSearchParams({ days: String(days), ...(from && { from }) })}`,
      ),
    refetchInterval: pollEvery(live),
    placeholderData: (p) => p,
  });
  useLive({ kind: 'branch', id: branchId }, () => q.refetch(), setLive);
  const c = q.data;
  const now = useServerNow(c?.now, q.dataUpdatedAt);
  if (!c)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={5} />;
  const people = c.resources.filter((r) => r.status === 'ACTIVE');
  const chosen = people.find((r) => r.id === who) ?? people[0];
  const lanes: Lane[] = week
    ? chosen
      ? Array.from({ length: c.days }, (_, i) => {
          const day = addDays(c.from, i);
          return { key: day, title: dayText(day, lang), day, resourceId: chosen.id };
        })
      : []
    : people.map((r) => ({ key: r.id, title: r.name, day: c.from, resourceId: r.id }));
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            aria-label={t('previous')}
            className="size-11 px-0"
            onClick={() => setFrom(addDays(c.from, -days))}
          >
            <ChevronLeft aria-hidden className="size-5" />
          </Button>
          <h2 className="heading" aria-live="polite">
            {week
              ? `${dayText(c.from, lang)} – ${dayText(addDays(c.from, c.days - 1), lang)}`
              : c.from === c.today
                ? t('today')
                : dayText(c.from, lang, 'long')}
          </h2>
          <Button
            variant="ghost"
            aria-label={t('next')}
            className="size-11 px-0"
            onClick={() => setFrom(addDays(c.from, days))}
          >
            <ChevronRight aria-hidden className="size-5" />
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          {week && people.length > 1 && (
            <div className="w-48">
              <Select label={t('withStaff')} value={chosen?.id} onChange={(e) => setWho(e.target.value)}>
                {people.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <div role="group" aria-label={t('calendar')} className="flex gap-1">
            {[false, true].map((w) => (
              <button
                key={String(w)}
                type="button"
                aria-pressed={w === week}
                className={cn(buttonClass('ghost', 'px-4'), w === week && 'bg-brand-soft text-brand-dark')}
                onClick={() => setWeek(w)}
              >
                {t(w ? 'week' : 'day')}
              </button>
            ))}
          </div>
        </div>
      </div>
      <p className="max-w-2xl text-sm text-muted-strong">{t('calendarNote')}</p>
      {lanes.length ? (
        <Lanes c={c} lanes={lanes} branchId={branchId} now={now} />
      ) : (
        <p className="rounded-2xl border border-line bg-white px-5 py-6 text-lg">{t('noTeam')}</p>
      )}
    </div>
  );
}
