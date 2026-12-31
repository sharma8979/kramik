'use client';
import { useId } from 'react';
import { addDays, clock, dayText } from '@/lib/format';
import { useT } from '../providers';
import { Button, Choice, Skeleton } from '../ui';

const PERIODS = [
  ['morning', 0, 12],
  ['afternoon', 12, 17],
  ['evening', 17, 24],
] as const;
/** The input covers the chip, invisible, so the whole chip is the control. */
const chip =
  'min-h-11 justify-center rounded-lg px-2 py-2 text-center tabular-nums [&>input]:absolute [&>input]:inset-0 [&>input]:size-full [&>input]:cursor-pointer [&>input]:opacity-0';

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
    );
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
        <div className="rounded-xl border border-line p-5">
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
                <legend className="mb-2 text-sm font-medium">{t(key)}</legend>
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {list.map((s) => (
                    <Choice
                      key={s.startAt}
                      name={`${id}-t`}
                      className={chip}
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
