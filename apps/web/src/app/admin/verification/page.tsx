'use client';
import type { Page, VerificationListItem } from '@kramik/shared';
import { VERIFICATION_STATUSES } from '@kramik/shared/values';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { StatusBadge } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Button, Failure, Select, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';

export default function VerificationPage() {
  const { t, lang } = useT();
  const [status, setStatus] = useState('PENDING');
  const q = useInfiniteQuery({
    queryKey: ['verification', status],
    queryFn: ({ pageParam }) =>
      api<Page<VerificationListItem>>(
        `/admin/verification?status=${status}${pageParam ? `&cursor=${pageParam}` : ''}`,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.nextCursor,
  });
  const rows = q.data?.pages.flatMap((p) => p.items);
  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-3xl font-medium tracking-tight">{t('verification')}</h1>
        <div className="w-52">
          <Select label={t('status')} value={status} onChange={(e) => setStatus(e.target.value)}>
            {VERIFICATION_STATUSES.filter((s) => s !== 'SUSPENDED').map((s) => (
              <option key={s} value={s}>
                {t(`status_${s}`)}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {q.isError && !rows ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !rows ? (
        <Skeleton />
      ) : !rows.length ? (
        <p className="text-muted-strong">{t('queueEmpty')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {rows.map((c) => (
            <li key={c.id}>
              <Link
                href={`/admin/verification/${c.id}`}
                className="flex min-h-16 items-center gap-4 py-4 hover:text-brand-dark"
              >
                <div className="mr-auto min-w-0">
                  <h2 className="font-medium">{c.businessName}</h2>
                  <p className="text-muted-strong">
                    {c.categoryName}
                    {c.locality && `, ${c.locality}`}
                    {c.submittedAt && `. ${t('submittedOn', { date: dateTime(c.submittedAt, lang) })}`}
                  </p>
                </div>
                <StatusBadge status={c.status} />
                <ChevronRight aria-hidden className="size-5 text-muted" />
              </Link>
            </li>
          ))}
        </ul>
      )}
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
