'use client';
import type { BookingStatusKey, TrackView } from '@kramik/shared';
import { Radio } from 'lucide-react';
import type { ReactNode } from 'react';
import { clock, clockRange, countdown, dayAndTime, dayKey, minutesUntil } from '@/lib/format';
import { useServerNow } from '@/lib/hooks';
import { useT } from '../providers';
import { Badge } from '../ui';

const TONE = {
  SCHEDULED: 'brand',
  WAITING: 'brand',
  CALLED: 'ok',
  IN_SERVICE: 'ok',
  COMPLETED: 'neutral',
  CANCELLED: 'neutral',
  NO_SHOW: 'warn',
} as const;
export const StatusOf = ({ status }: { status: BookingStatusKey }) => {
  const { t } = useT();
  return <Badge tone={TONE[status]}>{t(`st_${status}`)}</Badge>;
};
export const isActive = (s: BookingStatusKey) =>
  s === 'SCHEDULED' || s === 'WAITING' || s === 'CALLED' || s === 'IN_SERVICE';

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt className="text-sm text-muted-strong">{label}</dt>
    <dd className="text-xl font-medium tabular-nums">{children}</dd>
  </div>
);

/** The live turn. Shows a window instead of an exact time, and says so when the shop's data is old. */
export function TrackPanel({
  track,
  receivedAt,
  timezone,
  durationMin,
  live,
  shared,
}: {
  track: TrackView;
  receivedAt: number;
  timezone: string;
  durationMin?: number;
  live: boolean;
  /** Seen through a link by someone else, so it does not say "your". */
  shared?: boolean;
}) {
  const { t, lang } = useT();
  const now = useServerNow(track.now, receivedAt);
  const at = (iso: string) => clock(iso, lang, timezone);
  const { status: s, eta } = track;
  const active = isActive(s);
  const waiting = s === 'SCHEDULED' || s === 'WAITING';
  const minutes = eta ? minutesUntil(eta.start, now) : 0;
  const late =
    eta && track.scheduledStart
      ? Math.round((Date.parse(eta.start) - Date.parse(track.scheduledStart)) / 60_000)
      : 0;
  const left = track.graceDeadline ? Date.parse(track.graceDeadline) - now : 0;
  const later =
    s === 'SCHEDULED' &&
    !!track.scheduledStart &&
    dayKey(track.scheduledStart, timezone) !== dayKey(now, timezone);
  const headline =
    s === 'CALLED' && !track.arrived
      ? t(shared ? 'theirTurn' : 'yourTurn')
      : s === 'CALLED'
        ? t('hasArrived')
        : s === 'IN_SERVICE'
          ? t('serviceStarted')
          : s === 'SCHEDULED'
            ? t('bookedFor', { time: dayAndTime(track.scheduledStart!, lang, timezone, now, t) })
            : s === 'WAITING'
              ? !eta
                ? t('noEstimate')
                : minutes < 2
                  ? t('almostTurn')
                  : t('aboutMin', { n: minutes })
              : t(`ended${s}` as 'endedCOMPLETED');
  return (
    <section
      aria-label={t(shared ? 'tokenLabel' : 'yourToken')}
      className={`rounded-2xl border p-5 sm:p-7 ${s === 'CALLED' && !track.arrived ? 'border-brand bg-brand-soft' : 'border-line'}`}
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm text-muted-strong">{t(shared ? 'tokenLabel' : 'yourToken')}</p>
          <p className="text-5xl font-medium tracking-tight tabular-nums">{track.token}</p>
        </div>
        <StatusOf status={s} />
      </div>
      <div role="status" className="mt-6 space-y-1">
        <p className="text-2xl font-medium tracking-tight sm:text-3xl">{headline}</p>
        {s === 'CALLED' && !track.arrived && track.graceDeadline && (
          <p className="text-lg">
            {left > 0 ? t('arriveBy', { time: at(track.graceDeadline) }) : t('graceOver')}
          </p>
        )}
        {waiting && track.arrived && <p className="text-lg">{t('arrivedText')}</p>}
        {s === 'CALLED' && track.arrived && <p className="text-lg">{t('arrivedText')}</p>}
        {s === 'IN_SERVICE' && track.startedAt && (
          <p className="text-lg tabular-nums">
            {t('startedAt', { time: at(track.startedAt) })}
            {durationMin && Date.parse(track.startedAt) + durationMin * 60_000 > now && (
              <>
                {'. '}
                {t('usuallyEnds', {
                  time: clock(Date.parse(track.startedAt) + durationMin * 60_000, lang, timezone),
                })}
              </>
            )}
          </p>
        )}
        {s === 'COMPLETED' && track.completedAt && (
          <p className="text-lg tabular-nums">{t('finishedAt', { time: at(track.completedAt) })}</p>
        )}
        {late > 5 && <p className="text-lg text-warn-ink">{t('runningLate', { n: late })}</p>}
        {track.readyAt && <p>{t('notBefore', { time: at(track.readyAt) })}</p>}
      </div>
      {/* Ticks every second, so it stays outside the part that screen readers announce. */}
      {s === 'CALLED' && !track.arrived && left > 0 && (
        <p className="mt-2 text-lg font-medium text-brand-dark tabular-nums">
          {t('timeLeft', { time: countdown(left) })}
        </p>
      )}
      {waiting && eta && (
        <dl className="mt-6 grid grid-cols-2 gap-5 border-t border-line pt-5 sm:grid-cols-3">
          <Fact label={t('ahead')}>{eta.ahead}</Fact>
          <Fact label={t('expectedStart')}>{clockRange(eta.low, eta.high, lang, timezone)}</Fact>
          {durationMin && (
            <Fact label={t('expectedEnd')}>
              {clock(Date.parse(eta.start) + durationMin * 60_000, lang, timezone)}
            </Fact>
          )}
        </dl>
      )}
      {active && (
        <div className="mt-6 space-y-2 border-t border-line pt-4 text-sm text-muted-strong">
          {track.availability !== 'OPEN' && (
            <p>
              <Badge tone="warn">{t(`avail_${track.availability}`)}</Badge>
            </p>
          )}
          {waiting &&
            (later ? (
              <p>{t('dayNote')}</p>
            ) : track.confidence === 'STALE' ? (
              <p className="text-warn-ink">{t('staleNote')}</p>
            ) : (
              <>
                <p className={track.confidence === 'LIMITED' ? 'text-warn-ink' : undefined}>
                  {t(track.confidence === 'LIMITED' ? 'limitedNote' : 'shopUpdated', {
                    time: at(track.asOf ?? track.now),
                  })}
                </p>
                {eta && <p>{t('estimateNote')}</p>}
              </>
            ))}
          <p className="flex items-center gap-1.5">
            <Radio aria-hidden className={`size-4 shrink-0 ${live ? 'text-ok-ink' : 'text-warn-ink'}`} />
            {t(live ? 'liveOn' : 'liveOff')}
          </p>
        </div>
      )}
    </section>
  );
}
