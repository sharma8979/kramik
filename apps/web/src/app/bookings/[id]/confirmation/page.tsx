'use client';
import { CircleCheck } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { BookingLinks } from '@/components/booking/actions';
import { BookingProblem } from '@/components/booking/frame';
import { PolicyNotes, QuoteTable } from '@/components/booking/quote';
import { useBooking } from '@/components/booking/use-booking';
import { useT } from '@/components/providers';
import { Badge, buttonClass } from '@/components/ui';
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
    <div className="mx-auto max-w-2xl space-y-8 px-4 py-8 sm:px-6 md:py-12">
      <header>
        <CircleCheck aria-hidden className="mb-3 size-10 text-ok-ink" />
        <h1 className="text-3xl font-medium tracking-tight">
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
      <dl className="grid grid-cols-2 gap-5 rounded-2xl border border-line p-5 sm:p-7">
        <div>
          <dt className="text-sm text-muted-strong">{t(b.job ? 'jobNumber' : 'yourToken')}</dt>
          <dd className="text-5xl font-medium tracking-tight tabular-nums">{track.token}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-strong">{t('reference')}</dt>
          <dd className="text-lg font-medium break-words">{b.reference}</dd>
        </div>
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
      <div>
        <Link href={`/bookings/${b.id}`} className={buttonClass('primary', 'w-full sm:w-auto')}>
          {t('followTurn')}
        </Link>
        <p className="mt-3 text-muted-strong">
          {t(b.job ? 'jobNotYet' : 'arriveNote')} {!b.job && t('keepOpen')}
        </p>
      </div>
      <BookingLinks b={b} now={now} />
      <section aria-label={t('summary')} className="space-y-4">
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
