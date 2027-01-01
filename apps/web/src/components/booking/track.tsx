'use client';
import type { BookingStatusKey, TrackView } from '@kramik/shared';
import type { ReactNode } from 'react';
import { clock, clockRange, countdown, dayAndTime, dayKey, minutesUntil } from '@/lib/format';
import { useServerNow } from '@/lib/hooks';
import { useT } from '../providers';
import { Badge, cn, LiveDot, type Tone } from '../ui';

const TONE: Record<BookingStatusKey, Tone> = {
  SCHEDULED: 'indigo',
  WAITING: 'warn',
  CALLED: 'brand',
  IN_SERVICE: 'ok',
  COMPLETED: 'neutral',
  CANCELLED: 'bad',
  NO_SHOW: 'bad',
};
export const StatusOf = ({ status }: { status: BookingStatusKey }) => {
  const { t } = useT();
  return <Badge tone={TONE[status]}>{t(`st_${status}`)}</Badge>;
};
export const isActive = (s: BookingStatusKey) =>
  s === 'SCHEDULED' || s === 'WAITING' || s === 'CALLED' || s === 'IN_SERVICE';

const Fact = ({ label, children }: { label: string; children: ReactNode }) => (
  <div>
    <dt className="text-sm text-muted-strong">{label}</dt>
    <dd className="figures text-lg font-medium">{children}</dd>
  </div>
);
/** One of the large values on navy. */
export const NightFact = ({
  label,
  big,
  children,
}: {
  label: string;
  big?: boolean;
  children: ReactNode;
}) => (
  <div className="min-w-0">
    <dt className="eyebrow text-night-text">{label}</dt>
    <dd className={cn('figures mt-1.5 leading-tight', big ? 'text-4xl sm:text-5xl' : 'text-2xl sm:text-3xl')}>
      {children}
    </dd>
  </div>
);

/** Minutes before the expected start from which a turn counts as near. */
const NEAR_MIN = 15;
/** How far the visit has come. On a phone only the name of the last step reached is shown, and the bars. */
function Progress({ track, today, minutes }: { track: TrackView; today: boolean; minutes: number | null }) {
  const { t } = useT();
  const { status: s } = track;
  const called = !!track.calledAt && (s === 'CALLED' || s === 'IN_SERVICE' || s === 'COMPLETED');
  const begun = s === 'IN_SERVICE' || s === 'COMPLETED';
  const steps = [
    ['booked', true],
    ['waiting', begun || called || track.arrived || (today && (s === 'WAITING' || s === 'SCHEDULED'))],
    ['near', begun || called || (today && minutes !== null && minutes <= NEAR_MIN)],
    ['called', begun || called],
    ['arrived', begun || track.arrived],
    ['service', begun],
    ['done', s === 'COMPLETED'],
  ] as const;
  const last = steps.findLastIndex(([, done]) => done);
  return (
    <div className="border-t border-line p-5 sm:px-7">
      <p className="text-sm font-medium">{t('progress')}</p>
      <ol className="mt-3 grid grid-cols-7 gap-1.5 sm:gap-2">
        {steps.map(([key, done], i) => (
          <li
            key={key}
            aria-current={i === last ? 'step' : undefined}
            className={cn('text-center text-xs text-muted-strong', done && 'font-medium text-ink')}
          >
            <span
              aria-hidden
              className={cn('mb-2 block h-1.5 rounded-full', done ? 'bg-brand' : 'bg-line')}
            />
            <span className="max-sm:sr-only">{t(`step_${key}`)}</span>
          </li>
        ))}
      </ol>
      <p aria-hidden className="text-sm text-muted-strong sm:hidden">
        {t('stepOf', { n: last + 1, all: steps.length })}:{' '}
        <span className="font-medium text-ink">{t(`step_${steps[last]![0]}`)}</span>
      </p>
    </div>
  );
}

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
    // An estimate means the queue of that day is running: 1 am tonight is part of this evening.
    !eta &&
    dayKey(track.scheduledStart, timezone) !== dayKey(now, timezone);
  const from = eta ? Math.max(0, minutesUntil(eta.low, now)) : 0;
  const to = eta ? Math.max(from + 1, minutesUntil(eta.high, now)) : 0;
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
      className={cn(
        'overflow-hidden rounded-2xl border',
        s === 'CALLED' && !track.arrived ? 'border-brand bg-brand-soft' : 'border-line bg-white',
      )}
    >
      <dl className="night grid grid-cols-2 items-start gap-x-4 gap-y-5 p-5 sm:flex sm:flex-wrap sm:justify-between sm:gap-x-10 sm:p-7">
        <NightFact big label={t(shared ? 'tokenLabel' : 'yourToken')}>
          {track.token}
        </NightFact>
        {waiting && track.serving.length > 0 && (
          <NightFact label={t('nowServingShort')}>{track.serving.join(', ')}</NightFact>
        )}
        {waiting && eta && <NightFact label={t('ahead')}>{eta.ahead}</NightFact>}
        {waiting && eta && (
          <NightFact label={t('estWait')}>
            {to <= 5 ? t('fewMinutes') : t('waitMinutes', { a: from, b: to })}
          </NightFact>
        )}
        {s === 'SCHEDULED' && !eta && (
          <NightFact label={t('whenLabel')}>{at(track.scheduledStart!)}</NightFact>
        )}
        {s === 'CALLED' && track.calledAt && (
          <NightFact label={t('calledLabel')}>{at(track.calledAt)}</NightFact>
        )}
        {s === 'IN_SERVICE' && track.startedAt && (
          <NightFact label={t('startedLabel')}>{at(track.startedAt)}</NightFact>
        )}
        {s === 'COMPLETED' && track.completedAt && (
          <NightFact label={t('finishedLabel')}>{at(track.completedAt)}</NightFact>
        )}
      </dl>
      <div role="status" className="space-y-1 p-5 sm:px-7">
        <p className="font-display text-2xl tracking-tight sm:text-3xl">{headline}</p>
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
        <p className="-mt-2 px-5 pb-5 text-lg font-medium text-brand-dark tabular-nums sm:px-7">
          {t('timeLeft', { time: countdown(left) })}
        </p>
      )}
      {waiting && eta && (
        <dl className="grid grid-cols-2 gap-5 px-5 pb-5 sm:px-7">
          <Fact label={t('expectedStart')}>{clockRange(eta.low, eta.high, lang, timezone)}</Fact>
          {durationMin && (
            <Fact label={t('expectedEnd')}>
              {clock(Date.parse(eta.start) + durationMin * 60_000, lang, timezone)}
            </Fact>
          )}
        </dl>
      )}
      {(active || s === 'COMPLETED') && (
        <Progress track={track} today={!later} minutes={eta ? minutes : null} />
      )}
      {active && (
        <div className="space-y-2 border-t border-line p-5 text-sm text-muted-strong sm:px-7">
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
          <p className="flex items-center gap-2">
            <LiveDot on={live} />
            <span>{t(live ? 'liveOn' : 'liveOff')}</span>
          </p>
        </div>
      )}
    </section>
  );
}
