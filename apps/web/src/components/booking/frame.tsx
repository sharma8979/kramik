'use client';
import type { UseQueryResult } from '@tanstack/react-query';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { useT } from '../providers';
import { buttonClass, Failure, SignInPrompt, Skeleton } from '../ui';

/** Everything a page shows before its booking has loaded, or instead of it. */
export function BookingProblem({ q }: { q: UseQueryResult<unknown> }) {
  const { t } = useT();
  const path = usePathname();
  const status = q.error instanceof ApiError ? q.error.status : 0;
  if (!q.isError) return <Skeleton rows={5} />;
  if (status === 401)
    return (
      <div className="space-y-6">
        <SignInPrompt next={path} />
        <Link href="/bookings" className={buttonClass('ghost', '-ml-2 px-2')}>
          {t('guestTitle')}
        </Link>
      </div>
    );
  if (status === 404)
    return (
      <>
        <h1 className="mb-6 text-3xl font-medium">{t('notFound')}</h1>
        <Link href="/bookings" className={buttonClass()}>
          {t('seeBookings')}
        </Link>
      </>
    );
  return <Failure error={q.error} retry={() => void q.refetch()} />;
}
