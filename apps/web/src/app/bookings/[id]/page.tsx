'use client';
import type { BookingView } from '@kramik/shared';
import { WifiOff } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect } from 'react';
import { BookingActions, BookingLinks, Offer } from '@/components/booking/actions';
import { Arrival, Pin } from '@/components/booking/arrival';
import { BookingProblem } from '@/components/booking/frame';
import { JobPanel } from '@/components/booking/job';
import { PolicyNotes, QuoteTable } from '@/components/booking/quote';
import { ReviewSection } from '@/components/booking/review';
import { StatusOf, TrackPanel } from '@/components/booking/track';
import { useBooking } from '@/components/booking/use-booking';
import { BookingMoney } from '@/components/money';
import { useT } from '@/components/providers';
import { Badge, buttonClass, Section } from '@/components/ui';
import { api } from '@/lib/api';
import { dayAndTime, money } from '@/lib/format';
import type { Key } from '@/lib/i18n';

/**
 * Tells the shop that this page really showed the call. Only a visible page counts, because a missed booking can
 * depend on it.
 */
function useCallSeen(b: BookingView | undefined) {
  const { t } = useT();
  const id = b?.id;
  const calledAt = b?.track.status === 'CALLED' && !b.track.arrived ? b.track.calledAt : null;
  useEffect(() => {
    if (!id || !calledAt) return;
    let sent = false;
    const tell = () => {
      if (sent || document.visibilityState !== 'visible') return;
      sent = true;
      api(`/bookings/${id}/call-seen`, 'POST').catch(() => {
        sent = false;
      });
    };
    tell();
    const again = setInterval(tell, 5000);
    document.addEventListener('visibilitychange', tell);
    const title = document.title;
    document.title = `● ${t('yourTurn')}`;
    return () => {
      clearInterval(again);
      document.removeEventListener('visibilitychange', tell);
      document.title = title;
    };
    // The text only matters when the call arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, calledAt]);
}

function History({ b, now }: { b: BookingView; now: number }) {
  const { t, lang } = useT();
  const at = (iso: string) => dayAndTime(iso, lang, b.shop.timezone, now, t);
  return (
    <Section id="history" title={t('history')}>
      <ol className="space-y-3">
        {b.events.map((e) => (
          <li key={`${e.type}${e.at}`} className="flex flex-wrap justify-between gap-x-6">
            <span>
              {t(`ev_${e.type}` as Key)} <span className="text-muted-strong">{t(`by_${e.by}`)}</span>
              {e.from && e.to && (
                <span className="block text-sm text-muted-strong tabular-nums">
                  {at(e.from)} → {at(e.to)}
                </span>
              )}
            </span>
            <time dateTime={e.at} className="text-muted-strong tabular-nums">
              {at(e.at)}
            </time>
          </li>
        ))}
      </ol>
    </Section>
  );
}

export default function BookingPage() {
  const { t } = useT();
  const { id } = useParams<{ id: string }>();
  const { q, live, now, active } = useBooking(id);
  const b = q.data;
  useCallSeen(b);
  if (!b)
    return (
      <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 md:py-12">
        <BookingProblem q={q} />
      </div>
    );
  const { shop, quote, track } = b;
  const again = new URLSearchParams({
    services: quote.items.map((i) => i.serviceId).join(','),
    ...(quote.staffId && { staff: quote.staffId }),
    rebook: b.id,
  });
  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-8 sm:px-6 md:py-12">
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0">
          <h1 className="title">
            <Link href={`/businesses/${shop.businessId}`} className="hover:text-brand-dark">
              {shop.businessName}
            </Link>
          </h1>
          <p className="mt-1 text-muted-strong">
            <span className="figures">{b.reference}</span> · {shop.addressLine}, {shop.locality}, {shop.city}
          </p>
        </div>
        <p className="flex flex-wrap gap-2">
          <StatusOf status={track.status} />
          {shop.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
        </p>
      </header>
      {q.isError && (
        <p role="status" className="flex items-center gap-2 rounded-xl bg-warn-soft px-4 py-3 text-warn-ink">
          <WifiOff aria-hidden className="size-4 shrink-0" /> {t('liveOff')}
        </p>
      )}
      <Offer b={b} now={now} />
      {b.job ? (
        <JobPanel b={b} now={now} />
      ) : (
        <TrackPanel
          track={track}
          receivedAt={q.dataUpdatedAt}
          timezone={shop.timezone}
          durationMin={quote.durationMin}
          live={live}
        />
      )}
      {b.service.startException && (
        <p className="rounded-xl bg-warn-soft px-4 py-3 text-warn-ink">
          {t('startedNoPin', { reason: t(`exc_${b.service.startException}`) })}
        </p>
      )}
      <Pin b={b} />
      <Arrival b={b} />
      {b.cancelReason && (
        <p>
          {t('reason')}: {b.cancelReason}
        </p>
      )}
      {b.cancelFeeMinor > 0 && <p>{t('feeAccepted', { fee: money(b.cancelFeeMinor) })}</p>}
      {active ? (
        <>
          {!b.job && track.status !== 'IN_SERVICE' && !track.arrived && (
            <p className="text-muted-strong">{t('keepOpen')}</p>
          )}
          <BookingLinks b={b} now={now} />
          <BookingActions b={b} now={now} />
        </>
      ) : (
        <Link href={`/book/${shop.branchId}?${again}`} className={buttonClass()}>
          {t('bookAgain')}
        </Link>
      )}
      {track.status === 'COMPLETED' && <ReviewSection bookingId={b.id} />}
      <Section id="summary" title={t('summary')}>
        <dl className="mb-5 grid gap-x-6 gap-y-3 sm:grid-cols-2">
          <div>
            <dt className="text-sm text-muted-strong">{t('withStaff')}</dt>
            <dd className="font-medium">{quote.staffName ?? t('anyone')}</dd>
          </div>
          {b.attendee && (
            <div>
              <dt className="text-sm text-muted-strong">{t('whoComing')}</dt>
              <dd className="font-medium">{b.attendee.name}</dd>
            </div>
          )}
        </dl>
        <QuoteTable quote={quote} />
        {b.service.finalAmountMinor !== null && (
          <p className="mt-4 flex justify-between gap-4 border-t border-line pt-4 text-lg font-medium">
            <span>
              {t('finalPrice')}
              {b.service.outcome === 'STOPPED_EARLY' && (
                <span className="block text-sm font-normal text-muted-strong">{t('stoppedEarly')}</span>
              )}
            </span>
            <span className="tabular-nums">{money(b.service.finalAmountMinor)}</span>
          </p>
        )}
        {active && (
          <div className="mt-4">
            <PolicyNotes policy={b.policy} mode={track.mode} estimate={quote.estimate} atShop={false} />
          </div>
        )}
      </Section>
      <Section id="payment" title={t('payment')}>
        <BookingMoney bookingId={b.id} version={`${track.status} ${b.payment.state}`} />
      </Section>
      <History b={b} now={now} />
    </div>
  );
}
