'use client';
import type { BoardEntry, BoardView, RescheduleView } from '@kramik/shared';
import { DEFER_MINUTES } from '@kramik/shared/values';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { SlotPicker } from '@/components/booking/slots';
import { StatusOf } from '@/components/booking/track';
import { api, ApiError } from '@/lib/api';
import { clock, clockRange, dayAndTime } from '@/lib/format';
import { useSave } from '@/lib/hooks';
import type { Charged } from './charge';
import { Finish, Priority, Start } from './serve';
import { useT } from '../providers';
import { Alert, Badge, Button, Check, Choice, cn, Failure, Field, Modal, Select, Skeleton } from '../ui';

interface P {
  e: BoardEntry;
  board: BoardView;
  now: number;
  onClose: () => void;
  /** The visit is over, so the money can be taken. */
  onFinished?: (b: Charged) => void;
}
/** The board is loaded again after each action, because one change can move everyone. */
export function useQueueAction(branchId: string, after?: () => void) {
  const qc = useQueryClient();
  return useSave<null>(() => {
    void qc.invalidateQueries({ queryKey: ['board', branchId] });
    void qc.invalidateQueries({ queryKey: ['calendar', branchId] });
    after?.();
  });
}
export const useAct = ({ e, board, onClose }: Pick<P, 'e' | 'board' | 'onClose'>) => {
  const save = useQueueAction(board.branch.id, onClose);
  return {
    ...save,
    act: (what: string, body?: object) => save.save(`/provider/bookings/${e.bookingId}/${what}`, body),
  };
};
type Act = ReturnType<typeof useAct>;
const ActError = ({ act }: { act: Act }) => {
  const { err } = useT();
  return act.formError && <Alert>{err(act.formError)}</Alert>;
};

function NoShow(p: P) {
  const { t } = useT();
  const act = useAct(p);
  const [told, setTold] = useState('');
  const seen = !!p.e.callSeenAt;
  return (
    <div className="space-y-4">
      <p>{t('noShowBody')}</p>
      {seen ? (
        <p>{t('sawCall')}</p>
      ) : (
        <fieldset className="space-y-2">
          <legend className="mb-2 font-medium">{t('howTold')}</legend>
          {(['PHONED', 'ANNOUNCED'] as const).map((k) => (
            <Choice key={k} name="told" checked={told === k} onChange={() => setTold(k)}>
              {t(`told_${k}`)}
            </Choice>
          ))}
        </fieldset>
      )}
      <ActError act={act} />
      <Button
        busy={act.busy}
        disabled={!seen && !told}
        onClick={() => act.act('no-show', { told: told || null })}
      >
        {t('noShowAction')}
      </Button>
    </div>
  );
}
function Defer(p: P) {
  const { t } = useT();
  const act = useAct(p);
  const [minutes, setMinutes] = useState<number>(DEFER_MINUTES[0]);
  return (
    <div className="space-y-4">
      <Select
        label={t('notBeforeLabel')}
        value={minutes}
        onChange={(e) => setMinutes(Number(e.target.value))}
      >
        {DEFER_MINUTES.map((n) => (
          <option key={n} value={n}>
            {t('readyIn', { n })}
          </option>
        ))}
      </Select>
      <ActError act={act} />
      <Button busy={act.busy} onClick={() => act.act('defer', { minutes })}>
        {t('moveBack')}
      </Button>
    </div>
  );
}
function Assign(p: P) {
  const { t } = useT();
  const act = useAct(p);
  const { e, board } = p;
  const chosen = board.resources.find((r) => r.staffId && r.staffId === e.preferredStaffId);
  return (
    <form
      className="space-y-4"
      onSubmit={(ev) => {
        ev.preventDefault();
        const f = new FormData(ev.currentTarget);
        act.act('assign', {
          staffId: f.get('staffId') || null,
          customerAgreed: f.get('agreed') === 'on',
          reason: String(f.get('reason')).trim(),
        });
      }}
    >
      {chosen && <p>{t('customerChose', { name: chosen.name })}</p>}
      <Select name="staffId" label={t('withStaff')} defaultValue={e.preferredStaffId ?? ''}>
        <option value="">{t('anyone')}</option>
        {board.resources.map(
          (r) =>
            r.staffId &&
            r.status === 'ACTIVE' && (
              <option key={r.id} value={r.staffId}>
                {r.name}
              </option>
            ),
        )}
      </Select>
      {chosen && <Check name="agreed" label={t('customerAgreed')} />}
      {act.fieldError('customerAgreed') && <Alert>{act.fieldError('customerAgreed')}</Alert>}
      <Field name="reason" label={t('reasonStaff')} maxLength={200} error={act.fieldError('reason')} />
      <ActError act={act} />
      <Button type="submit" busy={act.busy}>
        {t('save')}
      </Button>
    </form>
  );
}
function Reschedule(p: P) {
  const { t, lang } = useT();
  const act = useAct(p);
  const { e, now } = p;
  const [date, setDate] = useState('');
  const [startAt, setStartAt] = useState('');
  const q = useQuery({
    queryKey: ['staff-reschedule', e.bookingId, date, p.board.version],
    queryFn: () =>
      api<RescheduleView>(`/provider/bookings/${e.bookingId}/reschedule-options${date && `?date=${date}`}`),
    placeholderData: (d) => d,
  });
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton rows={3} />;
  const r = q.data;
  return (
    <form
      className="space-y-5"
      onSubmit={(ev) => {
        ev.preventDefault();
        const f = new FormData(ev.currentTarget);
        act.act('reschedule', {
          startAt,
          customerAgreed: f.get('agreed') === 'on',
          reason: String(f.get('reason')).trim(),
        });
      }}
    >
      <SlotPicker
        today={r.today}
        lastDate={r.lastDate}
        date={date || r.date}
        slots={r.slots}
        timezone={r.timezone}
        loading={q.isPlaceholderData}
        value={startAt}
        onDate={(d) => {
          setDate(d);
          setStartAt('');
        }}
        onPick={setStartAt}
      />
      <Check name="agreed" label={t('customerAgreed')} />
      {act.fieldError('customerAgreed') && <Alert>{act.fieldError('customerAgreed')}</Alert>}
      <Field name="reason" label={t('reasonStaff')} maxLength={200} error={act.fieldError('reason')} />
      <ActError act={act} />
      <Button type="submit" busy={act.busy} disabled={!startAt}>
        {startAt ? t('moveTo', { time: dayAndTime(startAt, lang, r.timezone, now, t) }) : t('changeTime')}
      </Button>
    </form>
  );
}
function Cancel(p: P) {
  const { t } = useT();
  const act = useAct(p);
  const [reason, setReason] = useState('');
  return (
    <div className="space-y-4">
      <Field
        label={t('reasonStaff')}
        maxLength={200}
        value={reason}
        error={act.fieldError('reason')}
        onChange={(e) => setReason(e.target.value)}
      />
      <ActError act={act} />
      <Button busy={act.busy} onClick={() => act.act('cancel', { reason: reason.trim() })}>
        {t('cancelBooking')}
      </Button>
    </div>
  );
}
const VIEWS = {
  defer: ['moveBack', Defer],
  assign: ['assignAction', Assign],
  reschedule: ['changeTime', Reschedule],
  cancel: ['cancelBooking', Cancel],
  priority: ['priorityAction', Priority],
  start: ['startCare', Start],
} as const;
function More(p: P) {
  const { t } = useT();
  const act = useAct(p);
  const [view, setView] = useState<keyof typeof VIEWS | null>(null);
  const { e, board } = p;
  const today = board.date === board.today;
  if (view) {
    const [title, Body] = VIEWS[view];
    return (
      <>
        <h3 className="mb-4 font-medium">{t(title)}</h3>
        <Body {...p} />
      </>
    );
  }
  const before = e.status === 'SCHEDULED' || e.status === 'WAITING';
  const row = 'w-full justify-start';
  return (
    <div className="space-y-2">
      {before && today && !e.arrivedAt && (
        <Button variant="secondary" className={row} busy={act.busy} onClick={() => act.act('check-in')}>
          {t('arriveAction')}
        </Button>
      )}
      {(e.status === 'WAITING' || e.status === 'CALLED') && !e.arrivedAt && (
        <Button variant="secondary" className={row} onClick={() => setView('defer')}>
          {t('moveBack')}
        </Button>
      )}
      {before && (
        <Button variant="secondary" className={row} onClick={() => setView('assign')}>
          {t('assignAction')}
        </Button>
      )}
      {e.status === 'SCHEDULED' && !e.arrivedAt && (
        <Button variant="secondary" className={row} onClick={() => setView('reschedule')}>
          {t('changeTime')}
        </Button>
      )}
      {before && today && board.canPrioritise && (
        <>
          {(e.status === 'WAITING' || e.arrivedAt) && !e.priority && (
            <Button variant="secondary" className={row} onClick={() => setView('priority')}>
              {t('priorityAction')}
            </Button>
          )}
          {e.canServe && (
            <Button variant="secondary" className={row} onClick={() => setView('start')}>
              {t('startCare')}
            </Button>
          )}
        </>
      )}
      <Button variant="secondary" className={row} onClick={() => setView('cancel')}>
        {t('cancelBooking')}
      </Button>
      <ActError act={act} />
    </div>
  );
}

const TITLES = {
  more: 'actionsFor',
  noShow: 'noShowTitle',
  start: 'startTitle',
  finish: 'finishTitle',
} as const;
const BODIES = { more: More, noShow: NoShow, start: Start, finish: Finish };

/** One booking is a card on a small screen and a line of a table on a large one. */
export const COLUMNS =
  'grid grid-cols-[3.25rem_minmax(0,1fr)] gap-x-4 gap-y-2 xl:grid-cols-[3.5rem_minmax(0,1fr)_minmax(0,1.7fr)_5.5rem_7.5rem_minmax(0,1.5fr)] xl:items-start';

/** `first`: the large button at the top already calls this customer. */
export function Entry({ e, board, now, first, onFinished }: Omit<P, 'onClose'> & { first: boolean }) {
  const { t, lang, err } = useT();
  const [open, setOpen] = useState<'more' | 'noShow' | 'start' | 'finish' | null>(null);
  const close = () => setOpen(null);
  const act = useAct({ e, board, onClose: close });
  const tz = board.branch.timezone;
  const at = (iso: string) => clock(iso, lang, tz);
  const called = e.status === 'CALLED';
  const graceOver = !!e.graceDeadline && Date.parse(e.graceDeadline) <= now;
  const serving = e.status === 'IN_SERVICE';
  const before = e.status === 'SCHEDULED' || e.status === 'WAITING';
  const Body = open && BODIES[open];
  const label = (what: string) => `${what}: ${t('tokenNo', { n: e.token })}`;
  return (
    <article className={cn(COLUMNS, 'px-4 py-4 sm:px-5')}>
      <p className="figures row-span-6 text-3xl font-medium xl:row-span-1 xl:text-xl">
        <span className="sr-only">{t('tokenLabel')} </span>
        {e.token}
      </p>
      <div className="min-w-0">
        <h3 className="font-medium break-words">{e.customer || t(`source_${e.source}`)}</h3>
        {e.reference && <p className="figures text-sm text-muted-strong">{e.reference}</p>}
      </div>
      <div className="min-w-0">
        <p>
          {e.services.join(', ')}{' '}
          <span className="text-muted-strong">{t('minutes', { n: e.durationMin })}</span>
        </p>
        <p className="text-sm text-muted-strong tabular-nums">
          {[
            e.scheduledStart ? t('appointmentAt', { time: at(e.scheduledStart) }) : t('inQueue'),
            before && e.low && e.high && t('expectedAt', { range: clockRange(e.low, e.high, lang, tz) }),
            e.startedAt && t('startedAt', { time: at(e.startedAt) }),
            e.startedAt && e.end && t('usuallyEnds', { time: at(e.end) }),
            e.resources.join(', '),
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
        {e.blocked && <p className="text-sm text-warn-ink">{t(`why_${e.blocked}`)}</p>}
        {e.readyAt && Date.parse(e.readyAt) > now && (
          <p className="text-sm text-warn-ink">{t('notBeforeStaff', { time: at(e.readyAt) })}</p>
        )}
        {called && e.calledAt && !e.arrivedAt && (
          <p className={`text-sm tabular-nums ${graceOver ? 'text-warn-ink' : 'text-muted-strong'}`}>
            {t('calledAtTime', { time: at(e.calledAt) })} · {t(e.callSeenAt ? 'sawCall' : 'notSeenCall')}
            {e.graceDeadline && ` · ${t('waitUntil', { time: at(e.graceDeadline) })}`}
          </p>
        )}
        {act.error && (
          <div className="mt-2">
            <Alert>
              {act.error instanceof ApiError && act.error.status === 0 ? t('networkError') : err(act.error)}
            </Alert>
          </div>
        )}
      </div>
      <p className="text-sm text-muted-strong xl:text-[15px] xl:text-ink">{t(`source_${e.source}`)}</p>
      <p className="flex flex-wrap gap-1.5">
        <StatusOf status={e.status} />
        {e.arrivedAt && e.status !== 'IN_SERVICE' && <Badge tone="indigo">{t('hasArrived')}</Badge>}
        {e.priority && <Badge tone="bad">{t('priorityBadge')}</Badge>}
      </p>
      {(board.canOperate || (e.canServe && (called || serving))) && (
        <div className="flex flex-wrap gap-2">
          {called && e.canServe && (
            <Button
              aria-haspopup="dialog"
              aria-label={label(t('startService'))}
              variant={e.arrivedAt ? 'primary' : 'secondary'}
              onClick={() => setOpen('start')}
            >
              {t('startService')}
            </Button>
          )}
          {serving && e.canServe && (
            <Button
              aria-haspopup="dialog"
              aria-label={label(t('finishService'))}
              onClick={() => setOpen('finish')}
            >
              {t('finishService')}
            </Button>
          )}
          {board.canOperate && e.callable && !first && (
            <Button
              busy={act.busy}
              aria-label={t('callNext', { n: e.token })}
              onClick={() => act.act('call')}
            >
              {t('callAction')}
            </Button>
          )}
          {board.canOperate && called && !e.arrivedAt && (
            <>
              <Button
                variant="secondary"
                busy={act.busy}
                aria-label={label(t('arriveAction'))}
                onClick={() => act.act('check-in')}
              >
                {t('arriveAction')}
              </Button>
              <Button
                variant="secondary"
                aria-haspopup="dialog"
                aria-label={label(t('noShowAction'))}
                disabled={!graceOver}
                onClick={() => setOpen('noShow')}
              >
                {t('noShowAction')}
              </Button>
            </>
          )}
          {board.canOperate && !serving && (
            <Button
              variant="secondary"
              aria-haspopup="dialog"
              aria-label={label(t('more'))}
              onClick={() => setOpen('more')}
            >
              {t('more')}
            </Button>
          )}
        </div>
      )}
      <Modal title={t(open ? TITLES[open] : 'actionsFor', { n: e.token })} open={!!open} onClose={close}>
        {Body && <Body e={e} board={board} now={now} onClose={close} onFinished={onFinished} />}
      </Modal>
    </article>
  );
}
