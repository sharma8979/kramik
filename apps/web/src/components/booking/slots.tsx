'use client';
import { useId } from 'react';
import { addDays, clock, clockRange, dayKey, dayText } from '@/lib/format';
import { useT } from '../providers';
import { Button, Choice, Skeleton } from '../ui';

const ALL_DAY_MS = 23 * 3_600_000;

/** From and to, in hours since the day began. A shop open past midnight also has times after hour 24. */
const PERIODS = [
  ['morning', 0, 12],
  ['afternoon', 12, 17],
  ['evening', 17, 24],
  ['afterMidnight', 24, 48],
] as const;
/** The input covers the chip, invisible, so the whole chip is the control. */
const chip =
  'min-h-11 justify-center rounded-xl px-2 py-2 text-center tabular-nums has-checked:border-ink has-checked:bg-ink has-checked:text-white [&>input]:absolute [&>input]:inset-0 [&>input]:size-full [&>input]:cursor-pointer [&>input]:opacity-0';

/** Days on which something can be brought in, with the opening hours of each. */
export function DayPicker({
  days,
  today,
  timezone,
  value,
  onPick,
}: {
  days: { date: string; from: string; to: string; left: number }[];
  today: string;
  timezone: string;
  value: string;
  onPick: (date: string) => void;
}) {
  const { t, lang } = useT();
  const id = useId();
  if (!days.length) return <p className="rounded-xl bg-surface p-5">{t('noTimes')}</p>;
  return (
    <fieldset className="min-w-0">
      <legend className="heading mb-3">{t('dropOffDay')}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        {days.map((d) => (
          <Choice
            key={d.date}
            name={id}
            checked={d.date === value}
            disabled={d.left <= 0}
            onChange={() => onPick(d.date)}
          >
            <span className="font-medium">
              {d.date === today
                ? t('today')
                : d.date === addDays(today, 1)
                  ? t('tomorrow')
                  : dayText(d.date, lang)}
            </span>
            <span className="block text-sm text-muted-strong tabular-nums">
              {Date.parse(d.to) - Date.parse(d.from) >= ALL_DAY_MS
                ? t('dropOffAnyTime')
                : t('dropOffWindow', { range: clockRange(d.from, d.to, lang, timezone) })}
              {d.left <= 3 && ` · ${d.left > 0 ? t('placesLeft', { n: d.left }) : t('dayFull')}`}
            </span>
          </Choice>
        ))}
      </div>
    </fieldset>
  );
}

/** A day, then a free time on it. Only times the server says are possible are ever listed. */
export function SlotPicker({
  today,
  lastDate,
  date,
  slots,
  timezone,
  closed,
  loading,
  value,
  onDate,
  onPick,
}: {
  today: string;
  lastDate: string;
  date: string;
  slots: { startAt: string }[];
  timezone: string;
  /** Said instead of the times when the day has none for a known reason. */
  closed?: string | null;
  /** The times still belong to the day chosen before, so they must not be offered. */
  loading: boolean;
  value: string;
  onDate: (d: string) => void;
  onPick: (startAt: string) => void;
}) {
  const { t, lang } = useT();
  const id = useId();
  const days: string[] = [];
  for (let d = today; d <= lastDate; d = addDays(d, 1)) days.push(d);
  const hour = (iso: string) =>
    Number(
      new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: timezone }).format(
        new Date(iso),
      ),
    ) + (dayKey(iso, timezone) > date ? 24 : 0);
  return (
    <div className="space-y-6">
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm font-medium">{t('date')}</legend>
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 py-1">
          {days.map((d) => (
            <Choice
              key={d}
              name={`${id}-d`}
              className={`${chip} shrink-0 px-3.5`}
              checked={d === date}
              onChange={() => onDate(d)}
            >
              <span className="whitespace-nowrap">
                {d === today ? t('today') : d === addDays(today, 1) ? t('tomorrow') : dayText(d, lang)}
              </span>
            </Choice>
          ))}
        </div>
      </fieldset>
      {loading ? (
        <Skeleton rows={2} />
      ) : closed || !slots.length ? (
        <div className="rounded-xl bg-surface p-5">
          <p>{closed ?? t('noTimes')}</p>
          {date < lastDate && (
            <Button variant="secondary" className="mt-4" onClick={() => onDate(addDays(date, 1))}>
              {t('nextDay')}
            </Button>
          )}
        </div>
      ) : (
        PERIODS.map(([key, from, to]) => {
          const list = slots.filter((s) => hour(s.startAt) >= from && hour(s.startAt) < to);
          return (
            list.length > 0 && (
              <fieldset key={key} className="min-w-0">
                <legend className="mb-2 text-sm font-medium">
                  {t(key)}
                  {/* The night of one day is the morning of the next, so the date has to be said. */}
                  {key === 'afterMidnight' && ` · ${dayText(addDays(date, 1), lang)}`}
                </legend>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {list.map((s) => (
                    <Choice
                      key={s.startAt}
                      name={`${id}-t`}
                      className={`${chip} figures`}
                      checked={s.startAt === value}
                      onChange={() => onPick(s.startAt)}
                    >
                      {clock(s.startAt, lang, timezone)}
                    </Choice>
                  ))}
                </div>
              </fieldset>
            )
          );
        })
      )}
    </div>
  );
}
