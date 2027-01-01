'use client';
import type { BookingListItem, Page } from '@kramik/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { api } from '@/lib/api';
import { useParty, useSave } from '@/lib/hooks';
import { PhoneCode } from '../phone-code';
import { useT } from '../providers';
import { Alert, Button, buttonClass, card, cn, Failure, SignInPrompt, Skeleton } from '../ui';
import { BookingRow } from './list-item';

function Items({ scope }: { scope: 'active' | 'past' }) {
  const { t } = useT();
  const q = useInfiniteQuery({
    queryKey: ['my-bookings', scope],
    queryFn: ({ pageParam }) =>
      api<Page<BookingListItem>>(`/me/bookings?scope=${scope}${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.nextCursor,
  });
  const items = q.data?.pages.flatMap((p) => p.items);
  if (q.isError && !items) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!items) return <Skeleton />;
  if (!items.length)
    return (
      <div className={cn(card, 'p-6')}>
        <p className="mb-4 text-lg">{t(scope === 'active' ? 'noActive' : 'noPast')}</p>
        <Link href="/explore" className={buttonClass()}>
          {t('findPlace')}
        </Link>
      </div>
    );
  return (
    <>
      <h2 className="sr-only">{t(scope)}</h2>
      <ul className="space-y-4">
        {items.map((b) => (
          <li key={b.id}>
            <BookingRow b={b} now={q.dataUpdatedAt} />
          </li>
        ))}
      </ul>
      {q.hasNextPage && (
        <Button
          variant="secondary"
          className="mt-6"
          busy={q.isFetchingNextPage}
          onClick={() => void q.fetchNextPage()}
        >
          {t('loadMore')}
        </Button>
      )}
    </>
  );
}
/** Bookings made with the same number before signing in. Both sides proved the number by code. */
function LinkGuest() {
  const { t, err } = useT();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['guest-bookings'],
    queryFn: () => api<{ count: number }>('/me/guest-bookings'),
  });
  const save = useSave(() => {
    void qc.invalidateQueries({ queryKey: ['guest-bookings'] });
    void qc.invalidateQueries({ queryKey: ['my-bookings'] });
  });
  if (!q.data?.count) return null;
  return (
    <div className="mb-6 space-y-3 rounded-2xl bg-brand-soft p-5">
      <p>{t('linkGuest', { n: q.data.count })}</p>
      {save.error && <Alert>{err(save.error)}</Alert>}
      <Button variant="secondary" busy={save.busy} onClick={() => save.save('/me/guest-bookings/link')}>
        {t('linkGuestDo')}
      </Button>
    </div>
  );
}
export function BookingList({ showDevInbox }: { showDevInbox: boolean }) {
  const { t, lang } = useT();
  const qc = useQueryClient();
  const party = useParty();
  const scope = useSearchParams().get('scope') === 'past' ? 'past' : 'active';
  return (
    <>
      <h1 className="title mb-6">{t('myBookings')}</h1>
      {party.error ? (
        <Failure error={party.error} retry={party.refetch} />
      ) : !party.ready ? (
        <Skeleton />
      ) : !party.known ? (
        <div className="space-y-10">
          <SignInPrompt next="/bookings" />
          <div className="max-w-md">
            <PhoneCode
              purpose="GUEST"
              heading="h2"
              title={t('guestTitle')}
              body={t('guestBody')}
              showDevInbox={showDevInbox}
              onCode={async (v) => {
                qc.setQueryData(['guest'], await api('/guest-sessions', 'POST', { ...v, language: lang }));
              }}
            />
          </div>
        </div>
      ) : (
        <>
          {party.me && <LinkGuest />}
          {party.guest && (
            <p className="mb-4 text-muted-strong">{t('guestShown', { phone: party.guest.phoneMasked })}</p>
          )}
          <nav
            aria-label={t('bookings')}
            className="mb-5 inline-flex gap-1 rounded-xl border border-line bg-surface p-1"
          >
            {(['active', 'past'] as const).map((s) => (
              <Link
                key={s}
                href={s === 'active' ? '/bookings' : '/bookings?scope=past'}
                aria-current={s === scope ? 'page' : undefined}
                className={cn(
                  buttonClass('ghost', 'rounded-lg px-4'),
                  s === scope && 'bg-ink text-white hover:bg-ink hover:text-white',
                )}
              >
                {t(s)}
              </Link>
            ))}
          </nav>
          <Items scope={scope} />
        </>
      )}
    </>
  );
}
