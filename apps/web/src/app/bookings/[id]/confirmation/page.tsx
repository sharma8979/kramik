'use client';
import { CircleCheck } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { BookingLinks } from '@/components/booking/actions';
import { BookingProblem } from '@/components/booking/frame';
import { PolicyNotes, QuoteTable } from '@/components/booking/quote';
import { NightFact } from '@/components/booking/track';
import { useBooking } from '@/components/booking/use-booking';
import { useT } from '@/components/providers';
import { Badge, buttonClass, card, cn } from '@/components/ui';
import { clock, clockRange, dayAndTime } from '@/lib/format';

export default function ConfirmationPage() {
  const { t, lang } = useT();
  const { id } = useParams<{ id: string }>();
  const { q, now } = useBooking(id);
  const b = q.data;
  if (!b)
    return (
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 md:py-12">
        <BookingProblem q={q} />
      </div>
    );
  const { shop, quote, track } = b;
  const { eta } = track;
  return (
    <div className="mx-auto max-w-2xl space-y-6 px-4 py-8 sm:px-6 md:py-12">
      <header>
        <span className="mb-4 flex size-12 items-center justify-center rounded-full border border-ok/30 bg-ok-soft text-ok-ink">
          <CircleCheck aria-hidden className="size-6" />
        </span>
        <h1 className="title">
          {t(
            track.mode === 'DROP_OFF'
              ? 'dropOffBooked'
              : track.mode === 'FIXED'
                ? 'timeBooked'
                : 'queueJoined',
          )}
        </h1>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-lg">
          {shop.businessName}
          {shop.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
        </p>
        <p className="text-muted-strong">
          {shop.addressLine}, {shop.locality}, {shop.city}
        </p>
      </header>
      <div className={cn(card, 'overflow-hidden')}>
        <dl className="night grid grid-cols-2 gap-5 p-5 sm:p-7">
          <NightFact big label={t(b.job ? 'jobNumber' : 'yourToken')}>
            {track.token}
          </NightFact>
          <div>
            <dt className="eyebrow text-night-text">{t('reference')}</dt>
            <dd className="figures mt-3 text-lg break-words">{b.reference}</dd>
          </div>
        </dl>
        <dl className="grid grid-cols-2 gap-5 p-5 sm:p-7">
          <div>
            <dt className="text-sm text-muted-strong">{t('whenLabel')}</dt>
            <dd className="font-medium tabular-nums">
              {track.scheduledStart
                ? `${dayAndTime(track.scheduledStart, lang, shop.timezone, now, t)}${
                    b.job && b.scheduledEnd ? ` – ${clock(b.scheduledEnd, lang, shop.timezone)}` : ''
                  }`
                : eta
                  ? t('likely', { range: clockRange(eta.low, eta.high, lang, shop.timezone) })
                  : t('noEstimate')}
            </dd>
          </div>
          <div>
            <dt className="text-sm text-muted-strong">{t('withStaff')}</dt>
            <dd className="font-medium">{quote.staffName ?? t('anyone')}</dd>
          </div>
        </dl>
      </div>
      <div>
        <Link href={`/bookings/${b.id}`} className={buttonClass('primary', 'w-full sm:w-auto')}>
          {t('followTurn')}
        </Link>
        <p className="mt-3 text-muted-strong">
          {t(b.job ? 'jobNotYet' : 'arriveNote')} {!b.job && t('keepOpen')}
        </p>
      </div>
      <BookingLinks b={b} now={now} />
      <section aria-label={t('summary')} className={cn(card, 'space-y-4 p-5 sm:p-6')}>
        <QuoteTable quote={quote} />
        <PolicyNotes
          policy={b.policy}
          mode={track.mode}
          estimate={quote.estimate}
          atShop={b.payment.method === 'PAY_AT_SHOP'}
        />
      </section>
    </div>
  );
}
