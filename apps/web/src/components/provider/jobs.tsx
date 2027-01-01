'use client';
import type { JobBoard, JobCard } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Radio } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { dayAndTime, dayText, money, paise } from '@/lib/format';
import { useSave, useServerNow } from '@/lib/hooks';
import { pollEvery, useLive } from '@/lib/live';
import { useT } from '../providers';
import { Alert, Badge, Button, Choice, Failure, Field, Modal, Skeleton } from '../ui';
import { useBranch } from './branch-frame';
import { ChargeDialog, type Charged } from './charge';
import { PinField, Reasons, reasonsFor } from './serve';

type Action =
  | 'RECEIVE'
  | 'INSPECT'
  | 'QUOTE'
  | 'APPROVE'
  | 'START'
  | 'DELAY'
  | 'RESUME'
  | 'READY'
  | 'RETURN'
  | 'COLLECT'
  | 'CLOSE';
/** The clock time `minutes` from now at the shop, in the form a date-and-time input wants. */
const shopLocal = (ms: number, timeZone: string) =>
  new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' })
    .format(new Date(ms))
    .replace(' ', 'T');
/** What a clock at the shop showing `local` means in world time. */
export function fromShopLocal(local: string, timeZone: string) {
  const asUtc = Date.parse(`${local}:00Z`);
  const shown = Date.parse(`${shopLocal(asUtc, timeZone)}:00Z`);
  return new Date(asUtc - (shown - asUtc)).toISOString();
}

interface P {
  job: JobCard;
  board: JobBoard;
  now: number;
  action: Action;
  onClose: () => void;
  /** The item was handed over, so the money can be taken. */
  onCollected?: (b: Charged) => void;
}
function ActionForm({ job, board, now, action, onClose, onCollected }: P) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const tz = board.branch.timezone;
  const save = useSave<null>(() => {
    void qc.invalidateQueries({ queryKey: ['jobs', board.branch.id] });
    onClose();
    if (action === 'COLLECT') onCollected?.({ bookingId: job.bookingId, token: job.token });
  });
  const list = reasonsFor({ canExcept: board.canExcept, noPhone: job.noPhone });
  const [without, setWithout] = useState(job.noPhone);
  const [reason, setReason] = useState<string>(job.noPhone ? 'NO_PHONE' : '');
  const pickup = action === 'RECEIVE' || action === 'DELAY';
  const needsNote = action === 'DELAY' || action === 'RETURN' || action === 'APPROVE';
  const withNote = !['QUOTE', 'CLOSE', 'COLLECT'].includes(action);
  const noteLabel = needsNote ? (action === 'APPROVE' ? 'jobAgreedHow' : 'jobWhy') : 'jobNote';
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const note = String(f.get('note') ?? '').trim();
        save.save(`/provider/bookings/${job.bookingId}/job`, {
          action,
          ...(withNote && { note: note || null }),
          ...(pickup && { estimatedPickup: fromShopLocal(String(f.get('pickup')), tz) }),
          ...(action === 'QUOTE' && {
            amountMinor: paise(f.get('amount')),
            description: String(f.get('description')).trim(),
          }),
          ...(action === 'COLLECT' &&
            (without ? { exception: reason, note } : { pin: String(f.get('pin')) })),
        });
      }}
    >
      <p>
        <span className="font-medium">{job.customer}</span> · {job.services.join(', ')}
      </p>
      {action === 'INSPECT' && <p>{t('jobInspectBody')}</p>}
      {action === 'READY' && <p>{t('jobReadyBody')}</p>}
      {action === 'RETURN' && <p>{t('jobReturnBody')}</p>}
      {action === 'QUOTE' && (
        <>
          <p>{t(job.noPhone ? 'jobQuoteNoPhone' : 'jobQuoteBody')}</p>
          <Field
            name="amount"
            label={t('jobAmount')}
            type="number"
            min={0}
            step="0.01"
            inputMode="decimal"
            required
            error={save.fieldError('amountMinor')}
          />
          <Field
            name="description"
            label={t('jobCovers')}
            maxLength={200}
            required
            minLength={5}
            error={save.fieldError('description')}
          />
        </>
      )}
      {pickup && (
        <Field
          name="pickup"
          label={t('readyAround')}
          type="datetime-local"
          required
          min={shopLocal(now, tz)}
          defaultValue={
            job.estimatedPickup && Date.parse(job.estimatedPickup) > now
              ? shopLocal(Date.parse(job.estimatedPickup), tz)
              : shopLocal(now + 24 * 3600_000, tz)
          }
          error={save.fieldError('estimatedPickup')}
        />
      )}
      {action === 'COLLECT' &&
        (without ? (
          <>
            <Reasons name="reason" list={list} value={reason} onChange={setReason} />
            <Field
              name="note"
              label={t('jobChecked')}
              maxLength={200}
              required
              minLength={5}
              error={save.fieldError('note')}
            />
          </>
        ) : (
          <>
            <p>{t('pinAskCollect')}</p>
            <PinField label={t('pinField')} error={save.fieldError('pin')} />
          </>
        ))}
      {withNote && (
        <Field
          name="note"
          label={t(noteLabel)}
          hint={needsNote ? undefined : t('optional')}
          maxLength={200}
          required={needsNote}
          minLength={needsNote ? 3 : undefined}
          error={save.fieldError('note')}
        />
      )}
      {withNote && action !== 'APPROVE' && !job.noPhone && (
        <p className="text-sm text-muted-strong">{t('jobNoteSeen')}</p>
      )}
      {save.formError && <Alert>{err(save.formError)}</Alert>}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={save.busy} disabled={action === 'COLLECT' && without && !reason}>
          {t(`act_${action}`)}
        </Button>
        {action === 'COLLECT' && !job.noPhone && list.length > 0 && (
          <Button type="button" variant="ghost" onClick={() => setWithout(!without)}>
            {t(without ? 'usePin' : 'collectWithout')}
          </Button>
        )}
      </div>
    </form>
  );
}

const tone = (s: string | null) =>
  s === 'READY' || s === 'COLLECTED' ? 'ok' : s === 'DELAYED' || s === 'QUOTED' ? 'warn' : 'brand';
function Job({ job, board, now, onCollected }: Pick<P, 'job' | 'board' | 'now' | 'onCollected'>) {
  const { t, lang } = useT();
  const [action, setAction] = useState<Action | null>(null);
  const tz = board.branch.timezone;
  const at = (iso: string) => dayAndTime(iso, lang, tz, now, t);
  const [first, ...rest] = job.actions as Action[];
  return (
    <article className="flex flex-wrap items-start gap-x-5 gap-y-3 py-5">
      <p className="w-14 shrink-0 text-4xl font-medium tracking-tight tabular-nums">
        <span className="sr-only">{t('jobNumber')} </span>
        {job.token}
      </p>
      <div className="min-w-0 flex-1 basis-56">
        <h2 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-medium">
          {job.customer || t('source_WALK_IN')}
          <Badge tone={job.status === 'CANCELLED' ? 'neutral' : tone(job.stage)}>
            {job.status === 'CANCELLED' ? t('st_CANCELLED') : t(`stage_${(job.stage ?? 'NONE') as 'INTAKE'}`)}
          </Badge>
          {job.overdue && <Badge tone="warn">{t('overdue')}</Badge>}
        </h2>
        <p>{job.services.join(', ')}</p>
        <p className="text-sm text-muted-strong tabular-nums">
          {[
            !job.stage && t('bringsOn', { day: dayText(job.day, lang) }),
            job.estimatedPickup &&
              job.stage !== 'COLLECTED' &&
              job.stage !== 'CLOSED' &&
              t('readyBy', { time: at(job.estimatedPickup) }),
            job.agreedMinor === null ? t('priceOpenJob') : t('agreedFor', { price: money(job.agreedMinor) }),
            job.reference,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {job.quote && (
          <p className="text-warn-ink">
            {t('quoteWaiting', { price: money(job.quote.amountMinor) })} {job.quote.description}
          </p>
        )}
        {job.note && !job.quote && <p className="text-sm">{job.note}</p>}
      </div>
      {first && (
        <div className="flex flex-wrap gap-2">
          {[first, ...rest].map((a, i) => (
            <Button
              key={a}
              variant={i === 0 ? 'primary' : 'secondary'}
              aria-haspopup="dialog"
              aria-label={`${t(`act_${a}`)}: ${t('jobNo', { n: job.token })}`}
              onClick={() => setAction(a)}
            >
              {t(`act_${a}`)}
            </Button>
          ))}
        </div>
      )}
      <Modal title={t('jobNo', { n: job.token })} open={!!action} onClose={() => setAction(null)}>
        {action && (
          <ActionForm
            job={job}
            board={board}
            now={now}
            action={action}
            onClose={() => setAction(null)}
            onCollected={onCollected}
          />
        )}
      </Modal>
    </article>
  );
}

function Limit({ board }: { board: JobBoard }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const save = useSave<null>(() => void qc.invalidateQueries({ queryKey: ['jobs', board.branch.id] }));
  return (
    <form
      className="flex flex-wrap items-end gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.save(`/provider/branches/${board.branch.id}/drop-off-limit`, {
          perDay: Number(new FormData(e.currentTarget).get('perDay')),
        });
      }}
    >
      <div className="w-64">
        <Field
          name="perDay"
          label={t('perDay')}
          type="number"
          min={0}
          max={200}
          required
          defaultValue={board.branch.perDay}
          error={save.fieldError('perDay')}
        />
      </div>
      <Button type="submit" variant="secondary" busy={save.busy}>
        {t('save')}
      </Button>
      <p role="status" className="pb-3 text-sm text-ok-ink">
        {save.saved && !save.busy && t('saved')}
      </p>
      {save.formError && <Alert>{err(save.formError)}</Alert>}
    </form>
  );
}

export function Jobs({ branchId }: { branchId: string }) {
  const { t } = useT();
  const { can } = useBranch(branchId);
  const [scope, setScope] = useState<'open' | 'done'>('open');
  const [charge, setCharge] = useState<Charged | null>(null);
  const [live, setLive] = useState(false);
  const q = useQuery({
    queryKey: ['jobs', branchId, scope],
    queryFn: () => api<JobBoard>(`/provider/branches/${branchId}/jobs?scope=${scope}`),
    refetchInterval: pollEvery(live),
    placeholderData: (p) => p,
  });
  useLive({ kind: 'branch', id: branchId }, () => q.refetch(), setLive);
  const now = useServerNow(q.data?.now, q.dataUpdatedAt);
  const board = q.data;
  if (!board)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={5} />;
  return (
    <div className="space-y-8">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-strong">
        <Radio aria-hidden className={`size-4 shrink-0 ${live ? 'text-ok-ink' : 'text-warn-ink'}`} />
        {q.isError ? t('queueOfflineNote') : t(live ? 'liveOn' : 'liveOff')}
        {board.branch.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
      </p>
      {!board.branch.enabled && <Alert>{t('jobsOff')}</Alert>}
      <div role="radiogroup" aria-label={t('jobs')} className="flex max-w-md gap-2">
        {(['open', 'done'] as const).map((s) => (
          <Choice key={s} name="scope" className="flex-1" checked={scope === s} onChange={() => setScope(s)}>
            {t(`jobs_${s}`)}
          </Choice>
        ))}
      </div>
      {q.isPlaceholderData ? (
        <Skeleton rows={3} />
      ) : board.jobs.length ? (
        <ul className="divide-y divide-line border-y border-line">
          {board.jobs.map((j) => (
            <li key={j.bookingId}>
              <Job
                job={j}
                board={board}
                now={now}
                onCollected={can('payments.record') ? setCharge : undefined}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="border-y border-line py-6 text-lg">{t('noJobs')}</p>
      )}
      {can('branch.settings') && <Limit board={board} />}
      <ChargeDialog of={charge} onClose={() => setCharge(null)} />
    </div>
  );
}
