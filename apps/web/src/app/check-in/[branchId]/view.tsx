'use client';
import type { BookingListItem, BookingView, Page } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { BookingRow } from '@/components/booking/list-item';
import { PartyGate } from '@/components/booking/party-gate';
import { useT } from '@/components/providers';
import { Alert, Button, buttonClass, Failure, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';

/** Opened by scanning the changing code in the shop. One tap says "I am here"; it never starts a service. */
function Here({ branchId, code }: { branchId: string; code: string }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const [done, setDone] = useState<BookingView | null>(null);
  const q = useQuery({
    queryKey: ['my-bookings', 'here', branchId],
    queryFn: () => api<Page<BookingListItem>>('/me/bookings?scope=active&limit=50'),
  });
  const save = useSave<BookingView>((b) => {
    qc.setQueryData(['booking', b.id], b);
    void qc.invalidateQueries({ queryKey: ['my-bookings'] });
    setDone(b);
  });
  if (done)
    return (
      <div role="status">
        <CircleCheck aria-hidden className="mb-3 size-10 text-ok-ink" />
        <h2 className="text-2xl font-medium tracking-tight">{t('checkInDone')}</h2>
        <p className="mt-1 mb-6 text-lg">{t('checkInDoneBody')}</p>
        <Link href={`/bookings/${done.id}`} className={buttonClass()}>
          {t('followTurn')}
        </Link>
      </div>
    );
  if (!q.data)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={2} />;
  const mine = q.data.items.filter((b) => b.branchId === branchId && b.canCheckIn);
  return (
    <div className="space-y-5">
      {save.error && <Alert>{err(save.error)}</Alert>}
      {mine.length === 0 && (
        <>
          <p className="text-lg">{t('checkInNone')}</p>
          <Link href={`/book/${branchId}?source=qr`} className={buttonClass()}>
            {t('joinHere')}
          </Link>
        </>
      )}
      {mine.length > 1 && <h2 className="text-xl font-medium">{t('checkInWhich')}</h2>}
      <ul className="divide-y divide-line">
        {mine.map((b) => (
          <li key={b.id} className="pb-5">
            <BookingRow b={b} now={q.dataUpdatedAt} />
            <Button
              className="min-h-14 w-full text-lg"
              busy={save.busy}
              onClick={() => save.save(`/bookings/${b.id}/check-in`, { code })}
            >
              {t('checkInAs', { n: b.token })}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
function Inner({ showDevInbox }: { showDevInbox: boolean }) {
  const { branchId } = useParams<{ branchId: string }>();
  const code = useSearchParams().get('c') ?? '';
  return (
    <PartyGate next={`/check-in/${branchId}?c=${encodeURIComponent(code)}`} showDevInbox={showDevInbox}>
      <Here branchId={branchId} code={code} />
    </PartyGate>
  );
}
export function CheckInPage({ showDevInbox }: { showDevInbox: boolean }) {
  const { t } = useT();
  return (
    <div className="mx-auto max-w-xl px-4 py-8 sm:px-6 md:py-12">
      <h1 className="mb-6 text-3xl font-medium tracking-tight">{t('checkInTitle')}</h1>
      <Suspense fallback={<Skeleton />}>
        <Inner showDevInbox={showDevInbox} />
      </Suspense>
    </div>
  );
}
