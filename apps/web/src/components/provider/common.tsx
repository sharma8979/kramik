'use client';
import type { BranchSetupView, WeeklyHours } from '@kramik/shared';
import { DAYS } from '@kramik/shared/values';
import { useQueryClient } from '@tanstack/react-query';
import { LocateFixed } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { clockOf } from '@/lib/format';
import { useSave } from '@/lib/hooks';
import type { Key } from '@/lib/i18n';
import { locate } from '@/lib/place';
import { useAreas } from '../place-picker';
import { useT } from '../providers';
import { SketchMap } from '../sketch-map';
import { Alert, Badge, Button, Check, Failure, Field, SignInPrompt, Skeleton } from '../ui';
import { useMe } from '@/lib/hooks';

const STATUS_TONE = { VERIFIED: 'ok', PENDING: 'brand', DRAFT: 'neutral' } as const;
export const StatusBadge = ({ status }: { status: string }) => {
  const { t } = useT();
  return (
    <Badge tone={STATUS_TONE[status as keyof typeof STATUS_TONE] ?? 'warn'}>
      {t(`status_${status}` as Key)}
    </Badge>
  );
};
/** Page frame for signed-in areas: waits for the session, then asks for sign-in or shows the page. */
export function Gate({
  next,
  framed,
  children,
}: {
  next: string;
  /** What is inside fills the whole width and brings its own margins. */
  framed?: boolean;
  children: ReactNode;
}) {
  const me = useMe();
  if (me.data) return children;
  return (
    <div className={framed ? 'mx-auto max-w-page px-4 py-8 sm:px-6 md:py-12' : undefined}>
      {me.isError ? (
        <Failure error={me.error} retry={() => void me.refetch()} />
      ) : me.data === null ? (
        <SignInPrompt next={next} />
      ) : (
        <Skeleton />
      )}
    </div>
  );
}
/** Every setup write returns the whole refreshed branch, so the screen always shows what was stored. */
export function useSetupSave(branchId: string, after?: () => void) {
  const qc = useQueryClient();
  return useSave<BranchSetupView>((out) => {
    qc.setQueryData(['setup', branchId], out);
    void qc.invalidateQueries({ queryKey: ['provider-businesses'] });
    after?.();
  });
}
export const FormError = ({ error }: { error: unknown }) => {
  const { err } = useT();
  return error ? <Alert>{err(error)}</Alert> : null;
};
export const text = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
export const num = (f: FormData, k: string) => (f.get(k) ? Number(f.get(k)) : null);

type Details = BranchSetupView['details'];
export const readBranch = (f: FormData) => ({
  name: text(f, 'branchName'),
  addressLine: text(f, 'addressLine'),
  locality: text(f, 'locality'),
  city: text(f, 'city'),
  pinCode: text(f, 'pinCode'),
  lat: num(f, 'lat'),
  lng: num(f, 'lng'),
  contactPhone: text(f, 'contactPhone') || null,
});
export function BranchFields({
  value,
  locked,
  fieldError,
}: {
  value?: Details;
  locked?: boolean;
  fieldError: (k: string) => string | undefined;
}) {
  const { t } = useT();
  const [pos, setPos] = useState({
    lat: value ? String(value.lat) : '',
    lng: value ? String(value.lng) : '',
  });
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const areas = useAreas(!locked);
  const [lat, lng] = [parseFloat(pos.lat), parseFloat(pos.lng)];
  const at = Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
  const field = (name: keyof Details, label: Key, extra = {}) => (
    <Field
      name={name === 'name' ? 'branchName' : name}
      label={t(label)}
      defaultValue={String(value?.[name] ?? '')}
      error={fieldError(name)}
      disabled={locked}
      required
      {...extra}
    />
  );
  const here = async () => {
    setBusy(true);
    setDenied(false);
    try {
      const p = await locate();
      setPos({ lat: p.lat.toFixed(6), lng: p.lng.toFixed(6) });
    } catch {
      setDenied(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4">
      {field(
        'name',
        'branchName',
        value ? { maxLength: 80 } : { defaultValue: t('mainBranch'), maxLength: 80 },
      )}
      {field('addressLine', 'addressLine', { maxLength: 200, autoComplete: 'street-address' })}
      <div className="grid gap-4 sm:grid-cols-3">
        {field('locality', 'locality', { maxLength: 80 })}
        {field('city', 'city', { maxLength: 80 })}
        {field('pinCode', 'pinCode', { inputMode: 'numeric', maxLength: 6 })}
      </div>
      <fieldset className="space-y-3" disabled={locked}>
        <p className="text-sm text-muted-strong">{t('pinHelp')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          {(['lat', 'lng'] as const).map((k) => (
            <Field
              key={k}
              name={k}
              label={t(k === 'lat' ? 'latitude' : 'longitude')}
              type="number"
              step="any"
              required
              value={pos[k]}
              onChange={(e) => setPos({ ...pos, [k]: e.target.value })}
              error={fieldError(k)}
            />
          ))}
        </div>
        {!locked && (
          <Button variant="secondary" busy={busy} onClick={() => void here()}>
            {!busy && <LocateFixed aria-hidden className="size-4" />} {t('useCurrent')}
          </Button>
        )}
        {denied && <Alert>{t('locationDenied')}</Alert>}
        {!locked && (
          <SketchMap
            label={t('mapShop')}
            points={[]}
            areas={areas}
            picked={at}
            onPick={(p) => setPos({ lat: p.lat.toFixed(6), lng: p.lng.toFixed(6) })}
          />
        )}
      </fieldset>
      <Field
        name="contactPhone"
        type="tel"
        prefix="+91"
        label={t('contactPhone')}
        hint={t('optional')}
        defaultValue={value?.contactPhone?.replace('+91', '') ?? ''}
        error={fieldError('contactPhone')}
      />
    </div>
  );
}

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const timeOf = (min: number) =>
  `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
/** A closing time at or before the opening time means the next day: 02:00 is stored as 26:00 and midnight as 24:00. */
const closing = (from: string, to: string) =>
  from && to ? timeOf((minutes(to) % 1440) + (minutes(to) % 1440 <= minutes(from) ? 1440 : 0)) : to;
/** Two periods with an hour between them, or nothing if the day is too short for that. */
const split = ([from, to]: [string, string]): [string, string][] | null => {
  const [a, b] = [minutes(from), minutes(to)];
  const pause = a < 780 && b > 840 ? 780 : Math.min(Math.floor((a + b) / 120) * 60, 1320);
  return pause > a && pause + 60 < b
    ? [
        [from, timeOf(pause)],
        [timeOf(pause + 60), to],
      ]
    : null;
};

/** Up to two periods a day. */
export function HoursEditor({ value, onChange }: { value: WeeklyHours; onChange: (v: WeeklyHours) => void }) {
  const { t } = useT();
  const input = 'h-11 rounded-lg border border-control bg-white px-2 tabular-nums';
  return (
    <div>
      <ul className="rows">
        {DAYS.map((d) => {
          const list = value[d] ?? [];
          const halves = list.length === 1 ? split(list[0]!) : null;
          const day = t(`day_${d}`);
          const set = (i: number, end: 0 | 1, v: string) =>
            onChange({
              ...value,
              [d]: list.map((w, j) =>
                j === i ? (end ? [w[0], closing(w[0], v)] : [v, closing(v, w[1])]) : w,
              ),
            });
          return (
            <li key={d} className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
              <Check
                className="w-36"
                label={day}
                checked={list.length > 0}
                onChange={(e) => onChange({ ...value, [d]: e.target.checked ? [['10:00', '20:00']] : [] })}
              />
              {!list.length && <span className="text-muted-strong">{t('closed')}</span>}
              {list.map((w, i) => (
                <span key={i} className="flex items-center gap-2">
                  <input
                    type="time"
                    required
                    className={input}
                    aria-label={t(i ? 'from_time2' : 'from_time', { day })}
                    value={w[0]}
                    onChange={(e) => set(i, 0, e.target.value)}
                  />
                  <span aria-hidden>–</span>
                  <input
                    type="time"
                    required
                    className={input}
                    aria-label={t(i ? 'to_time2' : 'to_time', { day })}
                    value={w[1] === '24:00' ? '00:00' : clockOf(w[1])}
                    onChange={(e) => set(i, 1, e.target.value)}
                  />
                  {w[1] > '24:00' && <span className="text-sm text-muted-strong">{t('theNextDay')}</span>}
                  {i > 0 && (
                    <Button
                      variant="ghost"
                      className="px-2"
                      onClick={() => onChange({ ...value, [d]: list.slice(0, i) })}
                    >
                      {t('remove')}
                    </Button>
                  )}
                </span>
              ))}
              {halves && (
                <Button variant="ghost" className="px-2" onClick={() => onChange({ ...value, [d]: halves })}>
                  {t('addBreak')}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      <Button
        variant="ghost"
        className="mt-2 px-2"
        onClick={() => onChange(Object.fromEntries(DAYS.map((d) => [d, value.mon ?? []])))}
      >
        {t('copyAll')}
      </Button>
      <p className="mt-2 text-sm text-muted-strong">{t('hoursNote')}</p>
    </div>
  );
}
