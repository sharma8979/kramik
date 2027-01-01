'use client';
import { useState } from 'react';
import { addDays, todayInIndia } from '@/lib/format';
import { useT } from './providers';
import { Button, Field } from './ui';

export interface Range {
  from: string;
  to: string;
}
const PRESETS = [7, 30, 90] as const;
/** Whole days up to today. `n` counts today as one of them. */
export const lastDays = (n: number): Range => {
  const to = todayInIndia();
  return { from: addDays(to, 1 - n), to };
};
/** Which days a page is about. Common choices first, then any two dates at most 92 days apart. */
export function RangePicker({
  value,
  onChange,
  children,
}: {
  value: Range;
  onChange: (r: Range) => void;
  children?: React.ReactNode;
}) {
  const { t } = useT();
  const [draft, setDraft] = useState(value);
  const set = (r: Range) => {
    setDraft(r);
    onChange(r);
  };
  const length = Math.round((Date.parse(draft.to) - Date.parse(draft.from)) / 86_400_000) + 1;
  const bad = !(length >= 1 && length <= 93);
  const type = (r: Range) => {
    setDraft(r);
    const days = (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000;
    if (days >= 0 && days <= 92) onChange(r);
  };
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <div role="group" aria-label={t('rangeLabel')} className="flex gap-1">
          {PRESETS.map((n) => {
            const r = lastDays(n);
            const on = r.from === value.from && r.to === value.to;
            return (
              <Button
                key={n}
                variant={on ? 'primary' : 'secondary'}
                aria-pressed={on}
                className="min-h-12 px-4 whitespace-nowrap"
                onClick={() => set(r)}
              >
                {t('rangeDays', { n })}
              </Button>
            );
          })}
        </div>
        <div className="w-40">
          <Field
            type="date"
            label={t('rangeFrom')}
            value={draft.from}
            max={todayInIndia()}
            onChange={(e) => type({ ...draft, from: e.target.value })}
          />
        </div>
        <div className="w-40">
          <Field
            type="date"
            label={t('rangeTo')}
            value={draft.to}
            onChange={(e) => type({ ...draft, to: e.target.value })}
          />
        </div>
        {children}
      </div>
      {bad && (
        <p role="alert" className="text-sm text-bad-ink">
          {t('rangeBad')}
        </p>
      )}
    </div>
  );
}
