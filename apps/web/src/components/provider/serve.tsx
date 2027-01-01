'use client';
import type { BoardEntry, BoardView, CheckInCodeView } from '@kramik/shared';
import { OUTCOMES, START_EXCEPTIONS } from '@kramik/shared/values';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { clock, money, paise } from '@/lib/format';
import { useServerNow } from '@/lib/hooks';
import { useT } from '../providers';
import { Qr } from '../qr';
import { Alert, Button, Check, Choice, Failure, Field, Skeleton } from '../ui';
import type { Charged } from './charge';
import { useAct } from './entry';

interface P {
  e: BoardEntry;
  board: BoardView;
  now: number;
  onClose: () => void;
  onFinished?: (b: Charged) => void;
}
/** Six digits only. Shared by starting a service and handing over finished work. */
export function PinField({ error, label }: { error?: string; label: string }) {
  return (
    <Field
      name="pin"
      label={label}
      error={error}
      inputMode="numeric"
      autoComplete="off"
      pattern="[0-9]{6}"
      maxLength={6}
      required
      autoFocus
      className="text-center text-3xl tracking-[0.4em] tabular-nums"
    />
  );
}
export const reasonsFor = (o: { canExcept: boolean; noPhone: boolean; clinical?: boolean }) =>
  START_EXCEPTIONS.filter((r) =>
    r === 'CLINICAL' ? !!o.clinical : r === 'NO_PHONE' && o.noPhone ? true : o.canExcept,
  );
export function Reasons({
  name,
  list,
  value,
  onChange,
}: {
  name: string;
  list: ReturnType<typeof reasonsFor>;
  value: string;
  onChange: (v: (typeof START_EXCEPTIONS)[number]) => void;
}) {
  const { t } = useT();
  return (
    <fieldset className="space-y-2">
      <legend className="mb-2 font-medium">{t('excReason')}</legend>
      {list.map((r) => (
        <Choice key={r} name={name} checked={value === r} onChange={() => onChange(r)}>
          {t(`why_exc_${r}`)}
        </Choice>
      ))}
    </fieldset>
  );
}

/** With the customer's PIN, or with a written reason when there is none. */
export function Start(p: P) {
  const { t, err } = useT();
  const act = useAct(p);
  const { e, board } = p;
  const early = e.status !== 'CALLED';
  const list = reasonsFor({
    canExcept: board.canExcept && !early,
    noPhone: e.noPhone && !early,
    clinical: board.canPrioritise,
  });
  const [without, setWithout] = useState(early || (e.pinRequired && e.noPhone));
  const [reason, setReason] = useState<string>(list.length === 1 || e.noPhone ? (list[0] ?? '') : '');
  return (
    <form
      className="space-y-5"
      onSubmit={(ev) => {
        ev.preventDefault();
        const f = new FormData(ev.currentTarget);
        if (without) act.act('start-exception', { reason, note: String(f.get('note')).trim() });
        else act.act('start', { pin: f.get('pin') ?? null });
      }}
    >
      <p>
        <span className="font-medium">{e.customer}</span> · {e.services.join(', ')}
      </p>
      {without ? (
        <>
          <p>{t(e.noPhone ? 'startNoPhoneBody' : 'startNoPinBody')}</p>
          <Reasons name="reason" list={list} value={reason} onChange={setReason} />
          <Field
            name="note"
            label={t('startNote')}
            hint={t('startNoteHint')}
            maxLength={200}
            required
            error={act.fieldError('note')}
          />
        </>
      ) : e.pinRequired ? (
        <>
          <p>{t('pinAsk')}</p>
          <PinField label={t('pinField')} error={act.fieldError('pin')} />
        </>
      ) : (
        <p>{t('startNoPinNeeded')}</p>
      )}
      {act.formError && <Alert>{err(act.formError)}</Alert>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={act.busy} disabled={without && !reason}>
          {t('startService')}
        </Button>
        {!early && e.pinRequired && list.length > 0 && (
          <Button type="button" variant="ghost" onClick={() => setWithout(!without)}>
            {t(without ? 'usePin' : 'startWithout')}
          </Button>
        )}
      </div>
    </form>
  );
}

export function Finish(p: P) {
  const { t, err } = useT();
  const act = useAct({
    ...p,
    onClose: () => {
      p.onClose();
      p.onFinished?.({ bookingId: p.e.bookingId, token: p.e.token });
    },
  });
  const { e } = p;
  const [outcome, setOutcome] = useState<(typeof OUTCOMES)[number]>('DONE');
  const [amount, setAmount] = useState(e.priceOpen ? '' : String(e.totalMinor / 100));
  const stopped = outcome === 'STOPPED_EARLY';
  const minor = paise(amount);
  const max = e.priceOpen ? e.maxTotalMinor : e.totalMinor;
  const above = minor !== null && max !== null && minor > max;
  return (
    <form
      className="space-y-5"
      onSubmit={(ev) => {
        ev.preventDefault();
        const f = new FormData(ev.currentTarget);
        act.act('complete', {
          outcome,
          finalAmountMinor: minor,
          customerAgreed: f.get('agreed') === 'on',
          note: String(f.get('note') ?? '').trim() || null,
        });
      }}
    >
      <p>
        <span className="font-medium">{e.customer}</span> · {e.services.join(', ')}
      </p>
      <div role="radiogroup" aria-label={t('howItWent')} className="grid gap-2 sm:grid-cols-2">
        {OUTCOMES.map((o) => (
          <Choice key={o} name="outcome" checked={outcome === o} onChange={() => setOutcome(o)}>
            {t(`outcome_${o}`)}
          </Choice>
        ))}
      </div>
      <Field
        label={t('finalPriceRupees')}
        hint={
          e.priceOpen
            ? max === null
              ? t('agreedAtShop')
              : t('agreedUpTo', { price: money(max) })
            : t('agreedWas', { price: money(e.totalMinor) })
        }
        type="number"
        min={0}
        step="0.01"
        inputMode="decimal"
        required
        value={amount}
        error={act.fieldError('finalAmountMinor')}
        onChange={(ev) => setAmount(ev.target.value)}
      />
      {above && <Check name="agreed" label={t('agreedHigher')} />}
      {(above || stopped) && (
        <Field
          name="note"
          label={t('reasonStaff')}
          maxLength={200}
          required
          minLength={3}
          error={act.fieldError('note')}
        />
      )}
      <p className="text-sm text-muted-strong">{t('finishNote')}</p>
      {act.formError && <Alert>{err(act.formError)}</Alert>}
      <Button type="submit" busy={act.busy}>
        {t('finishService')}
      </Button>
    </form>
  );
}

/** Moves someone ahead because their care cannot wait. Only for people whose role allows it. */
export function Priority(p: P) {
  const { t, err } = useT();
  const act = useAct(p);
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        act.act('priority', { reason: String(new FormData(ev.currentTarget).get('reason')).trim() });
      }}
    >
      <p>{t('priorityBody')}</p>
      <Field
        name="reason"
        label={t('reasonPrivate')}
        maxLength={200}
        required
        error={act.fieldError('reason')}
      />
      {act.formError && <Alert>{err(act.formError)}</Alert>}
      <Button type="submit" busy={act.busy}>
        {t('priorityAction')}
      </Button>
    </form>
  );
}

/** Held up at the counter. A photo of it stops working within a couple of minutes. */
export function ArrivalCode({ branchId, timezone }: { branchId: string; timezone: string }) {
  const { t, lang } = useT();
  const q = useQuery({
    queryKey: ['arrival-code', branchId],
    queryFn: () => api<CheckInCodeView>(`/provider/branches/${branchId}/check-in-code`),
    gcTime: 0,
    refetchInterval: 30_000,
  });
  const now = useServerNow(q.data?.now, q.dataUpdatedAt);
  if (!q.data)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={3} />;
  const over = Date.parse(q.data.expiresAt) <= now;
  return (
    <div className="space-y-4 text-center">
      <p>{t('arrivalCodeBody')}</p>
      {over ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : (
        <Qr
          value={`${window.location.origin}${q.data.path}`}
          label={t('arrivalCode')}
          className="mx-auto size-64"
        />
      )}
      <p className="text-sm text-muted-strong tabular-nums">
        {t('worksUntil', { time: clock(q.data.expiresAt, lang, timezone) })}
      </p>
    </div>
  );
}
