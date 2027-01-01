'use client';
import type { BookingListItem, Page } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { Radio } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { BookingRow } from '@/components/booking/list-item';
import { useT } from '@/components/providers';
import { buttonClass, card, cn, Failure, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useParty } from '@/lib/hooks';

/** Leads straight to the turn that is running. With several, the customer chooses; with none, it says what to do. */
export function Live() {
  const { t } = useT();
  const router = useRouter();
  const party = useParty();
  const q = useQuery({
    queryKey: ['my-bookings', 'live'],
    queryFn: () => api<Page<BookingListItem>>('/me/bookings?scope=active&limit=10'),
    enabled: party.known,
  });
  const items = party.ready && !party.known ? [] : q.data?.items;
  const only = items?.length === 1 ? items[0]!.id : null;
  useEffect(() => {
    if (only) router.replace(`/bookings/${only}`);
  }, [only, router]);
  const error = party.error ?? q.error;
  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 md:py-12">
      <h1 className="title mb-6">{t('liveQueue')}</h1>
      {error && !items ? (
        <Failure error={error} retry={() => void (party.error ? party.refetch() : q.refetch())} />
      ) : !items || only ? (
        <Skeleton rows={4} />
      ) : items.length ? (
        <ul className="space-y-4">
          {items.map((b) => (
            <li key={b.id}>
              <BookingRow b={b} now={q.dataUpdatedAt} />
            </li>
          ))}
        </ul>
      ) : (
        <div className={cn(card, 'flex flex-col items-start gap-4 p-6 sm:p-8')}>
          <span className="flex size-12 items-center justify-center rounded-xl bg-brand-soft text-brand">
            <Radio aria-hidden className="size-6" />
          </span>
          <div>
            <h2 className="heading">{t('liveNone')}</h2>
            <p className="mt-1 max-w-xl text-muted-strong">{t('liveNoneBody')}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link href="/explore" className={buttonClass()}>
              {t('findPlace')}
            </Link>
            {!party.known && (
              <Link href="/bookings" className={buttonClass('secondary')}>
                {t('guestTitle')}
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
