'use client';
import type { ActivityView, BoardView } from '@kramik/shared';
import { AVAILABILITIES } from '@kramik/shared/values';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Plus, QrCode, Radio } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { addDays, clock, dayText } from '@/lib/format';
import { useSave, useServerNow } from '@/lib/hooks';
import { pollEvery, useLive } from '@/lib/live';
import { useT } from '../providers';
import { Alert, Badge, Button, buttonClass, Failure, Modal, Select, Skeleton } from '../ui';
import { useBranch } from './branch-frame';
import { ChargeDialog, type Charged } from './charge';
import { Entry, useQueueAction } from './entry';
import { ArrivalCode } from './serve';
import { WalkInDialog } from './walk-in';

/** While staff look at the queue, customers see live estimates. A hidden tab or closed laptop must not count. */
function useHeartbeat(branchId: string, on: boolean) {
  useEffect(() => {
    if (!on) return;
    const beat = () => {
      if (document.visibilityState === 'visible')
        api(`/provider/branches/${branchId}/heartbeat`, 'POST').catch(() => undefined);
    };
    beat();
    const id = setInterval(beat, 60_000);
    document.addEventListener('visibilitychange', beat);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', beat);
    };
  }, [branchId, on]);
}
function Availability({ board }: { board: BoardView }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const { id, availability } = board.branch;
  const save = useSave(() => void qc.invalidateQueries({ queryKey: ['board', id] }));
  return (
    <div className="w-48">
      <Select
        label={t('availability')}
        value={availability}
        disabled={save.busy}
        onChange={(e) => save.save(`/provider/branches/${id}`, { availability: e.target.value }, 'PATCH')}
      >
        {AVAILABILITIES.map((a) => (
          <option key={a} value={a}>
            {t(`avail_${a}`)}
          </option>
        ))}
      </Select>
      {save.error && <Alert>{err(save.error)}</Alert>}
    </div>
  );
}
function Team({ board }: { board: BoardView }) {
  const { t } = useT();
  return (
    <section aria-labelledby="team-now">
      <h2 id="team-now" className="mb-2 text-sm font-medium text-muted-strong">
        {t('staffNow')}
      </h2>
      <ul className="flex flex-wrap gap-2">
        {board.resources
          .filter((r) => r.status === 'ACTIVE')
          .map((r) => (
            <li key={r.id} className="rounded-lg border border-line px-3.5 py-2">
              <span className="font-medium">{r.name}</span>{' '}
              <span
                className={
                  r.currentToken === null && r.working ? 'text-ok-ink' : 'text-muted-strong tabular-nums'
                }
              >
                {r.currentToken !== null
                  ? t('withToken', { n: r.currentToken })
                  : t(r.working ? 'free' : 'notWorking')}
              </span>
            </li>
          ))}
      </ul>
    </section>
  );
}

/** What just happened, and who could not be reached. Loaded again whenever the board changes. */
function Activity({ board }: { board: BoardView }) {
  const { t, lang } = useT();
  const { id, timezone } = board.branch;
  const q = useQuery({
    queryKey: ['activity', id, board.version],
    queryFn: () => api<ActivityView>(`/provider/branches/${id}/activity`),
    placeholderData: (p) => p,
  });
  if (!q.data) return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : null;
  const { items, unreached } = q.data;
  return (
    <div className="space-y-8">
      {unreached.length > 0 && (
        <section aria-labelledby="unreached" className="rounded-xl bg-warn-soft p-4 text-warn-ink">
          <h2 id="unreached" className="font-medium">
            {t('unreachedTitle')}
          </h2>
          <p>{t('unreachedBody')}</p>
          <ul className="mt-2 list-inside list-disc tabular-nums">
            {unreached.map((u) => (
              <li key={`${u.bookingId}${u.type}`}>
                {t('tokenNo', { n: u.token })}: {t(`missed_${u.type as 'YOUR_TURN'}`)}
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="activity">
        <h2 id="activity" className="mb-2 text-xl font-medium">
          {t('activity')}
        </h2>
        {items.length ? (
          <ol className="divide-y divide-line border-y border-line">
            {items.slice(0, 8).map((i) => (
              <li key={i.id} className="flex flex-wrap justify-between gap-x-6 py-2.5">
                <span>
                  {i.token !== null && <span className="font-medium tabular-nums">{i.token}</span>}{' '}
                  {i.customer}: {t(`ev_${i.type as 'CALLED'}`)}
                </span>
                <span className="text-sm text-muted-strong tabular-nums">
                  {t(`who_${i.by}`)} · {clock(i.at, lang, timezone)}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="border-y border-line py-6">{t('noActivity')}</p>
        )}
      </section>
    </div>
  );
}

export function Queue({ branchId }: { branchId: string }) {
  const { t, lang, err } = useT();
  const router = useRouter();
  const asked = useSearchParams().get('date') ?? '';
  const { can } = useBranch(branchId);
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState(false);
  const [charge, setCharge] = useState<Charged | null>(null);
  const [staff, setStaff] = useState('');
  const [live, setLive] = useState(false);
  const q = useQuery({
    queryKey: ['board', branchId, asked],
    queryFn: () => api<BoardView>(`/provider/branches/${branchId}/queue${asked && `?date=${asked}`}`),
    refetchInterval: pollEvery(live),
  });
  useLive({ kind: 'branch', id: branchId }, () => q.refetch(), setLive);
  const board = q.data;
  const isToday = !!board && board.date === board.today;
  useHeartbeat(branchId, !!board?.canOperate && isToday);
  const now = useServerNow(board?.now, q.dataUpdatedAt);
  const act = useQueueAction(branchId);
  if (!board)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={5} />;
  const { branch, canOperate, entries, finished } = board;
  const next = entries.find((e) => e.callable);
  const shown = staff ? entries.filter((e) => e.resources.includes(staff)) : entries;
  const go = (d: string) =>
    router.replace(`/provider/branches/${branchId}/queue${d === board.today ? '' : `?date=${d}`}`);
  return (
    <div className="space-y-8">
      <div className="space-y-3">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-strong">
          <Radio aria-hidden className={`size-4 shrink-0 ${live ? 'text-ok-ink' : 'text-warn-ink'}`} />
          {q.isError ? t('queueOfflineNote') : t(live ? 'liveOn' : 'liveOff')}
          <span className="tabular-nums">{clock(q.dataUpdatedAt, lang, branch.timezone)}</span>
          {branch.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
        </p>
        <p className="max-w-2xl text-muted-strong">
          {t(canOperate ? 'queueOpenNote' : entries.some((e) => e.canServe) ? 'serveNote' : 'viewOnly')}
        </p>
        {branch.bookable && <p className="text-warn-ink">{t('notBookable')}</p>}
        {branch.admissionsPaused && <p className="text-warn-ink">{t('pausedNote')}</p>}
      </div>
      <Team board={board} />
      {canOperate && (
        <div className="flex flex-wrap items-end gap-3">
          {isToday && (
            <Button
              className="min-h-14 flex-1 basis-full text-lg sm:flex-none sm:basis-auto sm:px-8"
              disabled={!next}
              busy={act.busy}
              onClick={() => next && act.save(`/provider/bookings/${next.bookingId}/call`)}
            >
              {next ? t('callNext', { n: next.token }) : t('nobodyToCall')}
            </Button>
          )}
          <Button
            variant="secondary"
            className="min-h-12"
            aria-haspopup="dialog"
            onClick={() => setAdding(true)}
          >
            <Plus aria-hidden className="size-4" /> {t('addWalkIn')}
          </Button>
          {isToday && (
            <Button
              variant="secondary"
              className="min-h-12"
              aria-haspopup="dialog"
              onClick={() => setCode(true)}
            >
              <QrCode aria-hidden className="size-4" /> {t('arrivalCode')}
            </Button>
          )}
          <Button
            variant="secondary"
            className="min-h-12"
            disabled={act.busy}
            onClick={() =>
              act.save(`/provider/branches/${branchId}/admissions`, { paused: !branch.admissionsPaused })
            }
          >
            {t(branch.admissionsPaused ? 'resumeNew' : 'pauseNew')}
          </Button>
          {can('branch.settings') && <Availability board={board} />}
        </div>
      )}
      {act.error && <Alert>{err(act.error)}</Alert>}
      <section aria-labelledby="entries">
        <div className="mb-2 flex flex-wrap items-end justify-between gap-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label={t('previous')}
              disabled={board.date <= board.today}
              className={buttonClass('ghost', 'size-11 px-0')}
              onClick={() => go(addDays(board.date, -1))}
            >
              <ChevronLeft aria-hidden className="size-5" />
            </button>
            <h2 id="entries" className="text-xl font-medium">
              {isToday ? t('today') : dayText(board.date, lang)}
            </h2>
            <button
              type="button"
              aria-label={t('next')}
              className={buttonClass('ghost', 'size-11 px-0')}
              onClick={() => go(addDays(board.date, 1))}
            >
              <ChevronRight aria-hidden className="size-5" />
            </button>
          </div>
          {board.resources.length > 1 && (
            <div className="w-52">
              <Select label={t('withStaff')} value={staff} onChange={(e) => setStaff(e.target.value)}>
                <option value="">{t('allStatuses')}</option>
                {board.resources.map((r) => (
                  <option key={r.id} value={r.name}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
        </div>
        {shown.length ? (
          <ul className="divide-y divide-line border-y border-line">
            {shown.map((e) => (
              <li key={e.bookingId}>
                <Entry
                  e={e}
                  board={board}
                  now={now}
                  first={e === next}
                  onFinished={can('payments.record') ? setCharge : undefined}
                />
              </li>
            ))}
          </ul>
        ) : (
          <p className="border-y border-line py-6 text-lg">{t('noEntries')}</p>
        )}
        <p className="mt-3 text-sm text-muted-strong tabular-nums">
          {t('finishedCounts', { a: finished.completed, b: finished.cancelled, c: finished.noShow })}
        </p>
      </section>
      {isToday && <Activity board={board} />}
      <Modal title={t('arrivalCode')} open={code} onClose={() => setCode(false)}>
        <ArrivalCode branchId={branchId} timezone={branch.timezone} />
      </Modal>
      <ChargeDialog of={charge} onClose={() => setCharge(null)} />
      <WalkInDialog key={String(adding)} board={board} open={adding} onClose={() => setAdding(false)} />
    </div>
  );
}
