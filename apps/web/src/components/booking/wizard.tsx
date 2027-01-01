'use client';
import type {
  AttendeeView,
  AvailabilityView,
  BookingView,
  BusinessDetail,
  HoldView,
  PayOrderView,
} from '@kramik/shared';
import { RELATIONSHIPS } from '@kramik/shared/values';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { clock, clockRange, countdown, dayAndTime, minutesUntil, money, priceText } from '@/lib/format';
import { useParty, useSave, useServerNow } from '@/lib/hooks';
import { PhoneCode } from '../phone-code';
import { useT } from '../providers';
import {
  Alert,
  Badge,
  Button,
  buttonClass,
  card,
  Check,
  Choice,
  cn,
  Failure,
  Field,
  Select,
  Skeleton,
} from '../ui';
import { PolicyNotes, QuoteTable } from './quote';
import { DayPicker, SlotPicker } from './slots';

const STEPS = ['services', 'time', 'review'] as const;
const STEP_NAMES = { services: 'stepServices', time: 'stepTime', review: 'stepReview' } as const;
type Step = (typeof STEPS)[number];
type Go = (changes: Record<string, string | null>, replace?: boolean) => void;
interface Choices {
  serviceIds: string[];
  /** Empty = anyone. */
  staffId: string;
  mode: 'LIVE_QUEUE' | 'FIXED' | 'DROP_OFF' | '';
  date: string;
  startAt: string;
}
type Shop = BusinessDetail;
type Reserve = ReturnType<typeof useSave<HoldView>>;

const Title = ({ children }: { children: string }) => <h2 className="heading mb-4">{children}</h2>;
/** Stays in reach at the bottom of a phone, above the navigation bar. */
const Bar = ({ children }: { children: React.ReactNode }) => (
  <div className="sticky bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-10 -mx-5 -mb-5 mt-8 flex flex-wrap items-center justify-between gap-3 rounded-b-2xl border-t border-line bg-white px-5 py-3 sm:-mx-7 sm:-mb-7 sm:px-7 sm:py-4 md:bottom-0">
    {children}
  </div>
);

function Services({ shop, choice, go }: { shop: Shop; choice: Choices; go: Go }) {
  const { t, lang } = useT();
  const branch = shop.branches[0]!;
  const { serviceIds, staffId } = choice;
  const chosen = branch.services.filter((s) => serviceIds.includes(s.id));
  const able = branch.team.filter((p) => serviceIds.every((id) => p.serviceIds.includes(id)));
  const wanted = branch.team.find((p) => p.id === staffId);
  const unable = !!staffId && !able.some((p) => p.id === staffId);
  const toggle = (id: string) =>
    go(
      {
        services: branch.services
          .map((s) => s.id)
          .filter((x) => (x === id ? !serviceIds.includes(id) : serviceIds.includes(x)))
          .join(','),
        start: null,
        hold: null,
      },
      true,
    );
  return (
    <>
      <Title>{t('chooseServices')}</Title>
      <div role="group" aria-label={t('chooseServices')} className="space-y-3">
        {branch.services.map((s) => (
          <Choice
            key={s.id}
            type="checkbox"
            checked={serviceIds.includes(s.id)}
            disabled={serviceIds.length >= 6 && !serviceIds.includes(s.id)}
            onChange={() => toggle(s.id)}
          >
            <span className="flex flex-wrap items-baseline justify-between gap-x-4">
              <span className="font-medium">{(lang === 'hi' && s.nameHi) || s.name}</span>
              <span className="figures font-medium">{priceText(s.pricing, t)}</span>
            </span>
            {s.description && <span className="block text-muted-strong">{s.description}</span>}
            <span className="block text-sm text-muted-strong tabular-nums">
              {t('usually', { a: s.durationLowMin, b: s.durationHighMin })}
            </span>
          </Choice>
        ))}
      </div>
      {chosen.length > 0 && able.length + (unable ? 1 : 0) > 0 && (
        <fieldset className="mt-8">
          <legend className="heading mb-4">{t('chooseStaff')}</legend>
          {unable && (
            <div className="mb-3">
              <Alert>{t('staffCannot', { name: wanted?.name ?? '' })}</Alert>
            </div>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            <Choice name="staff" checked={!staffId} onChange={() => go({ staff: null, start: null }, true)}>
              {t('anyone')}
              <span className="block text-sm text-muted-strong">{t('anyoneNote')}</span>
            </Choice>
            {able.map((p) => (
              <Choice
                key={p.id}
                name="staff"
                checked={p.id === staffId}
                onChange={() => go({ staff: p.id, start: null }, true)}
              >
                {p.name}
                {p.specialty && <span className="block text-sm text-muted-strong">{p.specialty}</span>}
              </Choice>
            ))}
          </div>
        </fieldset>
      )}
      <Bar>
        <p role="status" className="tabular-nums">
          {chosen.length > 0 && t('aboutMin', { n: chosen.reduce((n, s) => n + s.durationMin, 0) })}
        </p>
        <Button disabled={!chosen.length || unable} onClick={() => go({ step: 'time' })}>
          {t('continue')}
        </Button>
      </Bar>
    </>
  );
}

function Time({ shop, choice, go, reserve, submit }: StepProps) {
  const { t, lang, err } = useT();
  const branch = shop.branches[0]!;
  const { serviceIds, staffId, mode, date, startAt } = choice;
  const query = new URLSearchParams({
    serviceIds: serviceIds.join(','),
    ...(staffId && { staffId }),
    ...(date && { date }),
  });
  const q = useQuery({
    queryKey: ['availability', branch.id, query.toString()],
    queryFn: () => api<AvailabilityView>(`/branches/${branch.id}/availability?${query}`),
    refetchInterval: 30_000,
    placeholderData: (p) => p,
  });
  const a = q.data;
  if (q.isError && !a) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!a) return <Skeleton rows={4} />;
  const tz = a.timezone;
  const { eta, closed } = a.live;
  const free = !q.isPlaceholderData && a.fixed.slots.some((s) => s.startAt === startAt);
  const wait = eta ? minutesUntil(eta.start, q.dataUpdatedAt) : 0;
  const drop = a.dropOff;
  const ready =
    mode === 'LIVE_QUEUE'
      ? !closed
      : mode === 'DROP_OFF'
        ? !!drop?.days.some((d) => d.date === date && d.left > 0)
        : mode === 'FIXED' && free;
  return (
    <>
      <Title>{t('chooseTime')}</Title>
      {reserve.error && !reserve.busy && (
        <div className="mb-4">
          <Alert>{err(reserve.error)}</Alert>
        </div>
      )}
      <div role="radiogroup" aria-label={t('chooseTime')} className="space-y-3">
        {closed !== 'MODE_NOT_OFFERED' && (
          <Choice
            name="mode"
            checked={mode === 'LIVE_QUEUE' && !closed}
            disabled={!!closed}
            onChange={() => go({ mode: 'LIVE_QUEUE', start: null, date: null }, true)}
          >
            <span className="font-medium">{t('joinNow')}</span>
            {closed ? (
              <span className="block text-sm">{t(`why_${closed}`)}</span>
            ) : (
              <span className="block text-sm text-muted-strong">
                {eta && (
                  <span className="block text-ink tabular-nums">
                    {[
                      wait < 3 ? t('waitNone') : t('aboutMin', { n: wait }),
                      t('likely', { range: clockRange(eta.low, eta.high, lang, tz) }),
                      t('aheadCount', { n: eta.ahead }),
                    ].join(' · ')}
                  </span>
                )}
                {t('joinNowBody')}
              </span>
            )}
          </Choice>
        )}
        {a.fixed.closed !== 'MODE_NOT_OFFERED' && (
          <Choice
            name="mode"
            checked={mode === 'FIXED'}
            onChange={() => go({ mode: 'FIXED', start: null }, true)}
          >
            <span className="font-medium">{t('pickTime')}</span>
            <span className="block text-sm text-muted-strong">{t('pickTimeBody')}</span>
          </Choice>
        )}
        {drop && (
          <Choice
            name="mode"
            checked={mode === 'DROP_OFF' && !drop.closed}
            disabled={!!drop.closed || !!staffId}
            onChange={() => go({ mode: 'DROP_OFF', start: null, date: null }, true)}
          >
            <span className="font-medium">{t('dropOff')}</span>
            <span className="block text-sm text-muted-strong">
              {t(drop.closed ? `why_${drop.closed}` : staffId ? 'dropOffAnyone' : 'dropOffBody')}
            </span>
          </Choice>
        )}
      </div>
      {mode === 'FIXED' && (
        <div className="mt-8">
          <SlotPicker
            today={a.today}
            lastDate={a.lastDate}
            date={date || a.today}
            slots={a.fixed.slots}
            timezone={tz}
            closed={a.fixed.closed && t(`why_${a.fixed.closed}`)}
            loading={q.isPlaceholderData}
            value={startAt}
            onDate={(d) => go({ date: d, start: null }, true)}
            onPick={(s) => go({ start: s }, true)}
          />
        </div>
      )}
      {mode === 'DROP_OFF' && drop && !drop.closed && (
        <div className="mt-8">
          <DayPicker
            days={drop.days}
            today={a.today}
            timezone={tz}
            value={date}
            onPick={(d) => go({ date: d }, true)}
          />
        </div>
      )}
      {staffId && (mode === 'FIXED' ? !a.fixed.slots.length : closed === 'NO_FEASIBLE_SLOT') && (
        <Button variant="secondary" className="mt-4" onClick={() => go({ staff: null, start: null }, true)}>
          {t('tryAnyone')}
        </Button>
      )}
      <Bar>
        <Button variant="ghost" className="-ml-2 px-2" onClick={() => go({ step: 'services' })}>
          <ArrowLeft aria-hidden className="size-4" /> {t('back')}
        </Button>
        <Button disabled={!ready} busy={reserve.busy} onClick={submit}>
          {t('continue')}
        </Button>
      </Bar>
    </>
  );
}

interface StepProps {
  shop: Shop;
  choice: Choices;
  go: Go;
  reserve: Reserve;
  submit: () => void;
}
function Identity({ showDevInbox, onDone }: { showDevInbox: boolean; onDone: () => void }) {
  const { t, lang } = useT();
  const qc = useQueryClient();
  const path = usePathname();
  const params = useSearchParams();
  return (
    <div className="space-y-6">
      <PhoneCode
        purpose="GUEST"
        heading="h2"
        title={t('confirmPhone')}
        body={t('confirmPhoneBody')}
        showDevInbox={showDevInbox}
        onCode={async (v) => {
          qc.setQueryData(['guest'], await api('/guest-sessions', 'POST', { ...v, language: lang }));
          onDone();
        }}
      />
      <p className="text-muted-strong">
        {t('haveAccount')}{' '}
        <Link
          className="text-brand-dark underline underline-offset-4"
          href={`/auth?next=${encodeURIComponent(`${path}?${params}`)}`}
        >
          {t('signIn')}
        </Link>
      </p>
    </div>
  );
}

function Review({
  hold,
  receivedAt,
  go,
  reserve,
  submit,
}: StepProps & { hold: HoldView; receivedAt: number }) {
  const { t, lang, err } = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const party = useParty();
  const people = useQuery({
    queryKey: ['attendees'],
    queryFn: () => api<AttendeeView[]>('/me/attendees'),
    enabled: party.known,
  });
  const [who, setWho] = useState('');
  const confirm = useSave<BookingView>((b) => {
    qc.setQueryData(['booking', b.id], b);
    void qc.invalidateQueries({ queryKey: ['my-bookings'] });
    void qc.invalidateQueries({ queryKey: ['attendees'] });
    router.replace(`/bookings/${b.id}/confirmation`);
  });
  const { online, nowMinor } = hold.payment;
  const [payNow, setPayNow] = useState(online === 'REQUIRED');
  // The booking is made by the server when the payment arrives, not by this page.
  const pay = useSave<PayOrderView>((o) => router.push(`/pay/${o.id}`));
  const send = payNow ? pay : confirm;
  const now = useServerNow(hold.now, receivedAt);
  const left = Date.parse(hold.expiresAt) - now;
  const done = [confirm, pay].some((s) => s.busy || s.saved);
  const { shop, quote, eta } = hold;
  if (left <= 0 && !done) return <HoldEnded go={go} reserve={reserve} submit={submit} />;
  return (
    <form
      noValidate
      className="space-y-8"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        send.save(payNow ? '/payments/orders' : '/bookings', {
          holdId: hold.id,
          ...(who === 'new'
            ? {
                attendee: {
                  name: String(f.get('name')).trim(),
                  relationship: f.get('relationship'),
                  consent: f.get('consent') === 'on',
                },
              }
            : who && { attendeeId: who }),
        });
      }}
    >
      <div>
        <Title>{t('reviewTitle')}</Title>
        <p className="rounded-xl border border-warn/35 bg-warn-soft px-4 py-3 text-warn-ink tabular-nums">
          {t(hold.mode === 'LIVE_QUEUE' ? 'priceFor' : hold.mode === 'FIXED' ? 'heldFor' : 'placeHeldFor', {
            time: countdown(left),
          })}
        </p>
      </div>
      <section aria-label={t('summary')}>
        <dl className="mb-5 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-muted-strong">{t('whenLabel')}</dt>
            <dd className="font-medium">
              {hold.startAt ? dayAndTime(hold.startAt, lang, shop.timezone, now, t) : t('placeAtConfirm')}
              {hold.mode === 'DROP_OFF' && hold.endAt && ` – ${clock(hold.endAt, lang, shop.timezone)}`}
              {eta && (
                <span className="block font-normal tabular-nums">
                  {t('likely', { range: clockRange(eta.low, eta.high, lang, shop.timezone) })}
                </span>
              )}
            </dd>
          </div>
          {hold.mode !== 'DROP_OFF' && (
            <div>
              <dt className="text-sm text-muted-strong">{t('withStaff')}</dt>
              <dd className="font-medium">{quote.staffName ?? t('anyone')}</dd>
            </div>
          )}
        </dl>
        <QuoteTable quote={quote} />
        <div className="mt-4">
          <PolicyNotes
            policy={hold.policy}
            mode={hold.mode}
            estimate={quote.estimate}
            atShop={online === 'OFF'}
          />
        </div>
      </section>
      <fieldset>
        <legend className="heading mb-3">{t('whoComing')}</legend>
        <div className="grid gap-3 sm:grid-cols-2">
          <Choice name="who" checked={!who} onChange={() => setWho('')}>
            {t('me')}
          </Choice>
          {people.data?.map((p) => (
            <Choice key={p.id} name="who" checked={who === p.id} onChange={() => setWho(p.id)}>
              {p.name}
            </Choice>
          ))}
          <Choice name="who" checked={who === 'new'} onChange={() => setWho('new')}>
            {t('someoneElse')}
          </Choice>
        </div>
        {who === 'new' && (
          <div className="mt-4 space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field name="name" label={t('theirName')} maxLength={60} error={send.fieldError('name')} />
              <Select name="relationship" label={t('relationship')}>
                {RELATIONSHIPS.map((r) => (
                  <option key={r} value={r}>
                    {t(`rel_${r}`)}
                  </option>
                ))}
              </Select>
            </div>
            <Check name="consent" label={t('consent')} />
            {send.fieldError('consent') && <Alert>{send.fieldError('consent')}</Alert>}
          </div>
        )}
      </fieldset>
      {online !== 'OFF' && (
        <fieldset>
          <legend className="heading mb-3">{t('howToPay')}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {online === 'OPTIONAL' && (
              <Choice name="pay" checked={!payNow} onChange={() => setPayNow(false)}>
                <span>
                  {t('payAtShop')}
                  <span className="block text-sm text-muted-strong">{t('payAtShopNote')}</span>
                </span>
              </Choice>
            )}
            <Choice name="pay" checked={payNow} onChange={() => setPayNow(true)}>
              <span>
                {t('payOnlineNow', { amount: money(nowMinor) })}
                <span className="block text-sm text-muted-strong">
                  {t(online === 'REQUIRED' ? 'payFirstNote' : 'payOnlineNote')}
                </span>
              </span>
            </Choice>
          </div>
        </fieldset>
      )}
      {send.formError && (
        <div className="space-y-3">
          <Alert>
            {send.error instanceof ApiError && send.error.status === 0
              ? t('unknownResult')
              : err(send.formError)}
          </Alert>
          {send.error instanceof ApiError && [409, 410].includes(send.error.status) && (
            <Button variant="secondary" onClick={() => go({ step: 'time', hold: null, start: null })}>
              {t('otherTime')}
            </Button>
          )}
        </div>
      )}
      <Bar>
        <Button
          variant="ghost"
          className="-ml-2 px-2"
          disabled={done}
          onClick={() => {
            // Frees the time for others at once. It would also be freed when the hold runs out.
            void api(`/booking-holds/${hold.id}`, 'DELETE').catch(() => undefined);
            go({ step: 'time', hold: null });
          }}
        >
          <ArrowLeft aria-hidden className="size-4" /> {t('back')}
        </Button>
        <Button type="submit" busy={done}>
          {t(payNow ? 'goToPayment' : 'confirmBooking')}
        </Button>
      </Bar>
    </form>
  );
}
function HoldEnded({ go, reserve, submit }: Pick<StepProps, 'go' | 'reserve' | 'submit'>) {
  const { t, err } = useT();
  return (
    <div className="space-y-4">
      <h2 className="heading">{t('holdEnded')}</h2>
      <p className="text-muted-strong">{t('holdEndedBody')}</p>
      {reserve.error && !reserve.busy && <Alert>{err(reserve.error)}</Alert>}
      <div className="flex flex-wrap gap-3">
        <Button busy={reserve.busy} onClick={submit}>
          {t('tryAgainSame')}
        </Button>
        <Button variant="secondary" onClick={() => go({ step: 'time', hold: null, start: null })}>
          {t('otherTime')}
        </Button>
        <Link href="/bookings" className={buttonClass('ghost', 'px-2')}>
          {t('seeBookings')}
        </Link>
      </div>
    </div>
  );
}
/** With no hold yet: confirm who is booking, then reserve. With one: show exactly what the server has kept. */
function ReviewStep({ showDevInbox, holdId, ...p }: StepProps & { showDevInbox: boolean; holdId: string }) {
  const { t, err } = useT();
  const party = useParty();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['hold', holdId],
    queryFn: () => api<HoldView>(`/booking-holds/${holdId}`),
    enabled: !!holdId && party.known,
    refetchInterval: 30_000,
  });
  if (party.error) return <Failure error={party.error} retry={party.refetch} />;
  if (!party.ready) return <Skeleton rows={4} />;
  if (!party.known) return <Identity showDevInbox={showDevInbox} onDone={p.submit} />;
  const who = party.guest && (
    <p className="mt-6 text-sm text-muted-strong">
      {t('bookingAs', { phone: party.guest.phoneMasked })}{' '}
      <button
        type="button"
        className="min-h-11 text-brand-dark underline underline-offset-4"
        onClick={() =>
          void api('/guest-sessions/current', 'DELETE').then(() => {
            qc.setQueryData(['guest'], null);
            p.go({ hold: null }, true);
          })
        }
      >
        {t('useOther')}
      </button>
    </p>
  );
  if (!holdId)
    return (
      <div className="space-y-4">
        <Title>{t('reviewTitle')}</Title>
        {p.reserve.error && !p.reserve.busy && <Alert>{err(p.reserve.error)}</Alert>}
        <div className="flex flex-wrap gap-3">
          <Button busy={p.reserve.busy} onClick={p.submit}>
            {t('reserve')}
          </Button>
          <Button variant="secondary" onClick={() => p.go({ step: 'time', start: null })}>
            {t('otherTime')}
          </Button>
        </div>
        {who}
      </div>
    );
  if (q.data)
    return (
      <>
        <Review {...p} hold={q.data} receivedAt={q.dataUpdatedAt} />
        {who}
      </>
    );
  if (q.isError)
    return q.error instanceof ApiError && q.error.status >= 400 && q.error.status < 500 ? (
      <HoldEnded {...p} />
    ) : (
      <Failure error={q.error} retry={() => void q.refetch()} />
    );
  return <Skeleton rows={4} />;
}

/**
 * Every choice lives in the address, so Back, reload and signing in half-way keep it. It is kept here too, because
 * waiting for the address to change would make each tick slow.
 */
function useChoices(): [URLSearchParams, Go] {
  const initial = useSearchParams();
  const [params, setParams] = useState(() => new URLSearchParams(initial));
  useEffect(() => {
    const moved = () => setParams(new URLSearchParams(window.location.search));
    addEventListener('popstate', moved);
    return () => removeEventListener('popstate', moved);
  }, []);
  const go: Go = (changes, replace) => {
    // Read the address itself: two changes can happen before React renders again.
    const next = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(changes))
      if (v) next.set(k, v);
      else next.delete(k);
    window.history[replace ? 'replaceState' : 'pushState'](null, '', `?${next}`);
    setParams(next);
    if (!replace) {
      window.scrollTo(0, 0);
      document.getElementById('main')?.focus();
    }
  };
  return [params, go];
}
/** The server checks every choice again. */
export function BookingWizard({ showDevInbox }: { showDevInbox: boolean }) {
  const { t } = useT();
  const { branchId } = useParams<{ branchId: string }>();
  const [params, go] = useChoices();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['branch', branchId],
    queryFn: () => api<BusinessDetail>(`/branches/${branchId}`),
  });
  const get = (k: string) => params.get(k) ?? '';
  const reserve = useSave<HoldView>((h) => {
    qc.setQueryData(['hold', h.id], h);
    go({ step: 'review', hold: h.id }, get('step') === 'review');
  });
  const party = useParty();
  if (q.error instanceof ApiError && q.error.status === 404)
    return (
      <>
        <h1 className="title mb-6">{t('notFound')}</h1>
        <Link href="/explore" className={buttonClass()}>
          {t('explore')}
        </Link>
      </>
    );
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton rows={5} />;
  const shop = q.data;
  const branch = shop.branches[0]!;
  const mode = get('mode');
  const choice: Choices = {
    // Anything no longer offered is dropped, for example when booking again months later.
    serviceIds: branch.services.map((s) => s.id).filter((id) => get('services').split(',').includes(id)),
    staffId: get('staff'),
    mode: mode === 'LIVE_QUEUE' || mode === 'FIXED' || mode === 'DROP_OFF' ? mode : '',
    date: get('date'),
    startAt: get('start'),
  };
  const complete =
    choice.mode === 'LIVE_QUEUE' ||
    (choice.mode === 'FIXED' && !!choice.startAt) ||
    (choice.mode === 'DROP_OFF' && !!choice.date);
  const asked = STEPS.find((s) => s === get('step')) ?? 'services';
  const step: Step = !choice.serviceIds.length
    ? 'services'
    : asked === 'review' && !complete && !get('hold')
      ? 'time'
      : asked;
  const send = () =>
    reserve.save('/booking-holds', {
      branchId,
      serviceIds: choice.serviceIds,
      staffId: choice.staffId || null,
      mode: choice.mode,
      startAt: choice.mode === 'FIXED' ? choice.startAt : null,
      date: choice.mode === 'DROP_OFF' ? choice.date : null,
      source: get('source') === 'qr' ? 'QR' : 'ONLINE',
      rebookOfId: get('rebook') || null,
    });
  const p: StepProps = {
    shop,
    choice,
    go,
    reserve,
    submit: () => (step === 'time' && !party.known ? go({ step: 'review', hold: null }) : send()),
  };
  return (
    <>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-strong">
        <Link className="underline underline-offset-4" href={`/businesses/${shop.id}`}>
          {branch.addressLine}, {branch.locality}
        </Link>
        {shop.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
      </p>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h1 className="title">{t('bookAt', { name: shop.name })}</h1>
        <p aria-hidden className="figures text-sm text-muted-strong">
          {t('stepOf', { n: STEPS.indexOf(step) + 1, all: STEPS.length })}
        </p>
      </div>
      <ol className="my-6 grid grid-cols-3 gap-2 text-sm">
        {STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={s === step ? 'step' : undefined}
            className={cn('text-muted-strong', s === step && 'font-medium text-ink')}
          >
            <span
              aria-hidden
              className={cn(
                'mb-2 block h-1.5 rounded-full',
                i <= STEPS.indexOf(step) ? 'bg-brand' : 'bg-line',
              )}
            />
            {i + 1}. {t(STEP_NAMES[s])}
          </li>
        ))}
      </ol>
      <div className={cn(card, 'p-5 sm:p-7')}>
        {step === 'services' ? (
          <Services shop={shop} choice={choice} go={go} />
        ) : step === 'time' ? (
          <Time {...p} />
        ) : (
          <ReviewStep {...p} showDevInbox={showDevInbox} holdId={get('hold')} />
        )}
      </div>
    </>
  );
}
