'use client';
import type { BookingView, DeferOption, RescheduleView, ShareView } from '@kramik/shared';
import { DEFER_MINUTES } from '@kramik/shared/values';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, Clock, Navigation, Phone, Share2 } from 'lucide-react';
import { useState } from 'react';
import { api, ApiError, saveFile } from '@/lib/api';
import { calendarFile } from '@/lib/calendar';
import {
  clock,
  clockRange,
  countdown,
  dateTime,
  dayAndTime,
  directionsUrl,
  minutesUntil,
  money,
} from '@/lib/format';
import { useSave } from '@/lib/hooks';
import { useT } from '../providers';
import { Alert, Button, buttonClass, Choice, Failure, Field, Modal, Skeleton, TextArea } from '../ui';
import { SlotPicker } from './slots';

/** Every change answers with the whole booking, so the page shows what the server stored. */
export function useBookingSave(id: string, after?: () => void) {
  const qc = useQueryClient();
  return useSave<BookingView>((b) => {
    void qc.cancelQueries({ queryKey: ['booking', id] }).then(() => qc.setQueryData(['booking', id], b));
    void qc.invalidateQueries({ queryKey: ['my-bookings'] });
    after?.();
  });
}
const SaveError = ({ save }: { save: ReturnType<typeof useBookingSave> }) => {
  const { t, err } = useT();
  return (
    save.error && (
      <Alert>
        {save.error instanceof ApiError && save.error.status === 0 ? t('networkError') : err(save.error)}
      </Alert>
    )
  );
};
interface P {
  b: BookingView;
  now: number;
  onClose: () => void;
}

function Cancel({ b, onClose }: P) {
  const { t } = useT();
  const [reason, setReason] = useState('');
  const save = useBookingSave(b.id, onClose);
  const fee = b.actions.cancelFeeMinor;
  return (
    <div className="space-y-4">
      <p>{fee ? t('cancelFeeText', { fee: money(fee) }) : t('cancelFree')}</p>
      <TextArea
        label={t('reason')}
        hint={t('optional')}
        maxLength={200}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <SaveError save={save} />
      <div className="flex flex-wrap gap-3">
        <Button
          busy={save.busy}
          onClick={() =>
            save.save(`/bookings/${b.id}/cancel`, {
              acceptedFeeMinor: fee,
              ...(reason.trim() && { reason: reason.trim() }),
            })
          }
        >
          {t('cancelBooking')}
        </Button>
        <Button variant="secondary" onClick={onClose}>
          {t('keepBooking')}
        </Button>
      </div>
    </div>
  );
}
function Defer({ b, now, onClose }: P) {
  const { t, lang } = useT();
  const [minutes, setMinutes] = useState(0);
  const save = useBookingSave(b.id, onClose);
  const q = useQuery({
    queryKey: ['defer', b.id, b.track.version],
    queryFn: () => api<DeferOption[]>(`/bookings/${b.id}/defer-options`),
    placeholderData: (p) => p,
  });
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton rows={2} />;
  if (!q.data.length) {
    // The longest delay on offer may still end before the turn, or there may be no room left today.
    const away = b.track.eta ? minutesUntil(b.track.eta.start, now) : 0;
    return <p>{away >= DEFER_MINUTES.at(-1)! ? t('noNeed', { n: away }) : t('noLater')}</p>;
  }
  return (
    <div className="space-y-4">
      <p>{t('runLateBody')}</p>
      <div role="radiogroup" aria-label={t('runLateTitle')} className="space-y-2">
        {q.data.map((o) => (
          <Choice
            key={o.minutes}
            name="minutes"
            checked={o.minutes === minutes}
            onChange={() => setMinutes(o.minutes)}
          >
            <span className="font-medium">{t('readyIn', { n: o.minutes })}</span>
            <span className="block text-sm text-muted-strong tabular-nums">
              {t('likely', { range: clockRange(o.eta.low, o.eta.high, lang, b.shop.timezone) })} ·{' '}
              {t('aheadCount', { n: o.eta.ahead })}
            </span>
          </Choice>
        ))}
      </div>
      <SaveError save={save} />
      <Button
        disabled={!q.data.some((o) => o.minutes === minutes)}
        busy={save.busy}
        onClick={() => save.save(`/bookings/${b.id}/defer`, { minutes })}
      >
        {t('moveBack')}
      </Button>
    </div>
  );
}
function Reschedule({ b, now, onClose }: P) {
  const { t, lang } = useT();
  const [date, setDate] = useState('');
  const [startAt, setStartAt] = useState('');
  const save = useBookingSave(b.id, onClose);
  const q = useQuery({
    queryKey: ['reschedule', b.id, date, b.track.version],
    queryFn: () => api<RescheduleView>(`/bookings/${b.id}/reschedule-options${date && `?date=${date}`}`),
    placeholderData: (p) => p,
  });
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton rows={3} />;
  const r = q.data;
  const ok = !q.isPlaceholderData && r.slots.some((s) => s.startAt === startAt);
  return (
    <div className="space-y-5">
      {r.sameDayOnly && <p className="text-warn-ink">{t('sameDayOnly')}</p>}
      <SlotPicker
        today={r.sameDayOnly ? r.date : r.today}
        lastDate={r.sameDayOnly ? r.date : r.lastDate}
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
      <SaveError save={save} />
      <Button
        disabled={!ok}
        busy={save.busy}
        onClick={() => save.save(`/bookings/${b.id}/reschedule`, { startAt })}
      >
        {ok ? t('moveTo', { time: dayAndTime(startAt, lang, r.timezone, now, t) }) : t('changeTime')}
      </Button>
    </div>
  );
}
function Share({ b, onClose }: P) {
  const { t, lang, err } = useT();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['booking', b.id] });
  const [made, setMade] = useState<ShareView | null>(null);
  const make = useSave<ShareView>((s) => {
    setMade(s);
    void refresh();
  });
  const stop = useSave<null>(() => {
    void refresh();
    onClose();
  });

  const url = made ? `${window.location.origin}${made.path}` : '';
  return (
    <div className="space-y-4">
      <p>{t('shareBody')}</p>
      {made ? (
        <>
          <Field label={t('link')} readOnly value={url} onFocus={(e) => e.target.select()} />
          <p className="text-sm text-muted-strong">
            {t('linkUntil', { time: dateTime(made.expiresAt, lang) })}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              onClick={() =>
                void navigator.clipboard.writeText(url).then(
                  () => setCopied(true),
                  () => undefined,
                )
              }
            >
              {t(copied ? 'copied' : 'copy')}
            </Button>
            {'share' in navigator && (
              <Button
                variant="secondary"
                onClick={() => void navigator.share({ url }).catch(() => undefined)}
              >
                {t('share')}
              </Button>
            )}
          </div>
        </>
      ) : (
        <>
          {b.shared && <p className="text-muted-strong">{t('linkReplaces')}</p>}
          <Button busy={make.busy} onClick={() => make.save(`/bookings/${b.id}/share`)}>
            {t(b.shared ? 'newLink' : 'makeLink')}
          </Button>
        </>
      )}
      {(make.error ?? stop.error) && <Alert>{err(make.error ?? stop.error)}</Alert>}
      {(b.shared || made) && (
        <Button
          variant="ghost"
          className="-ml-2 px-2"
          busy={stop.busy}
          onClick={() => stop.save(`/bookings/${b.id}/share`, undefined, 'DELETE')}
        >
          {t('stopSharing')}
        </Button>
      )}
    </div>
  );
}

/** A time-limited offer of an earlier time. Doing nothing keeps the booking exactly as it is. */
export function Offer({ b, now }: { b: BookingView; now: number }) {
  const { t, lang } = useT();
  const save = useBookingSave(b.id);
  const o = b.offer;
  const left = o ? Date.parse(o.expiresAt) - now : 0;
  if (!o || left <= 0) return null;
  const at = (iso: string) => clock(iso, lang, b.shop.timezone);
  const mine = at(b.track.scheduledStart!);
  return (
    <section aria-labelledby="offer" className="space-y-4 rounded-2xl border border-brand bg-brand-soft p-5">
      <h2 id="offer" className="text-xl font-medium tabular-nums">
        {t('offerTitle', { time: at(o.startAt) })}
      </h2>
      <p className="tabular-nums">{t('offerBody', { time: mine, left: countdown(left) })}</p>
      <SaveError save={save} />
      <div className="flex flex-wrap gap-3">
        <Button busy={save.busy} onClick={() => save.save(`/slot-offers/${o.id}/accept`)}>
          {t('takeOffer', { time: at(o.startAt) })}
        </Button>
        <Button
          variant="secondary"
          disabled={save.busy}
          onClick={() => save.save(`/slot-offers/${o.id}/decline`)}
        >
          {t('keepTime', { time: mine })}
        </Button>
      </div>
    </section>
  );
}
function Earlier({ b }: { b: BookingView }) {
  const { t } = useT();
  const save = useBookingSave(b.id);
  return (
    <div className="space-y-2">
      {b.waiting ? (
        <p>
          {t('earlierOn')}{' '}
          <Button
            variant="ghost"
            className="px-2 text-brand-dark underline underline-offset-4"
            busy={save.busy}
            onClick={() => save.save(`/waitlist/${b.id}`, undefined, 'DELETE')}
          >
            {t('stopWatching')}
          </Button>
        </p>
      ) : (
        <Button
          variant="secondary"
          className="h-auto py-2.5 text-left"
          busy={save.busy}
          onClick={() => save.save('/waitlist', { bookingId: b.id })}
        >
          <Clock aria-hidden className="size-4 shrink-0" /> {t('earlier')}
        </Button>
      )}
      <p className="text-sm text-muted-strong">{t('earlierNote')}</p>
      <SaveError save={save} />
    </div>
  );
}

const DIALOGS = {
  cancel: ['cancelAsk', Cancel],
  defer: ['runLateTitle', Defer],
  reschedule: ['changeTime', Reschedule],
  share: ['shareTitle', Share],
} as const;
/** Getting there, sharing and the calendar. Also used on the confirmation page. */
export function BookingLinks({ b, now }: { b: BookingView; now: number }) {
  const { t } = useT();
  const [sharing, setSharing] = useState(false);
  const { shop } = b;
  return (
    <div className="flex flex-wrap gap-3">
      <a
        className={buttonClass('secondary')}
        target="_blank"
        rel="noopener noreferrer"
        href={directionsUrl(shop.lat, shop.lng)}
      >
        <Navigation aria-hidden className="size-4" /> {t('directions')}
      </a>
      {shop.phone && (
        <a className={buttonClass('secondary')} href={`tel:${shop.phone}`}>
          <Phone aria-hidden className="size-4" /> {t('call')}
        </a>
      )}
      {b.track.status === 'SCHEDULED' && b.scheduledEnd && (
        <Button
          variant="secondary"
          onClick={() =>
            saveFile(
              calendarFile(b, shop.businessName, `${window.location.origin}/bookings/${b.id}`),
              `${b.reference}.ics`,
            )
          }
        >
          <CalendarPlus aria-hidden className="size-4" /> {t('addCalendar')}
        </Button>
      )}
      <Button variant="secondary" aria-haspopup="dialog" onClick={() => setSharing(true)}>
        <Share2 aria-hidden className="size-4" /> {t('share')}
      </Button>
      <Modal title={t('shareTitle')} open={sharing} onClose={() => setSharing(false)}>
        <Share b={b} now={now} onClose={() => setSharing(false)} />
      </Modal>
    </div>
  );
}
export function BookingActions({ b, now }: { b: BookingView; now: number }) {
  const { t } = useT();
  const [open, setOpen] = useState<keyof typeof DIALOGS | null>(null);
  const { actions: a } = b;
  const [title, Body] = DIALOGS[open ?? 'cancel'];
  const close = () => setOpen(null);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-3 empty:hidden">
        {a.defer && (
          <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen('defer')}>
            {t('runLate')}
          </Button>
        )}
        {a.reschedule && (
          <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen('reschedule')}>
            {t('changeTime')}
          </Button>
        )}
        {a.cancel && (
          <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen('cancel')}>
            {t('cancelBooking')}
          </Button>
        )}
      </div>
      {a.waitlist && <Earlier b={b} />}
      <Modal title={t(title)} open={!!open} onClose={close}>
        <Body b={b} now={now} onClose={close} />
      </Modal>
    </div>
  );
}
