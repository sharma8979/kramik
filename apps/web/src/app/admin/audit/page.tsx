'use client';
import type { Page } from '@kramik/shared';
import { useInfiniteQuery } from '@tanstack/react-query';
import { PageTitle } from '@/components/admin/common';
import { useT } from '@/components/providers';
import { Button, Failure, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';

type Row = { id: string; createdAt: string; action: string; targetType: string; reason: string | null };
export default function AuditPage() {
  const { t, lang } = useT();
  const q = useInfiniteQuery({
    queryKey: ['admin-audit'],
    queryFn: ({ pageParam }) => api<Page<Row>>(`/admin/audit${pageParam ? `?cursor=${pageParam}` : ''}`),
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.nextCursor,
  });
  const when = new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  const rows = q.data?.pages.flatMap((p) => p.items);
  return (
    <>
      <PageTitle>{t('audit')}</PageTitle>
      {q.isError && !rows ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !rows ? (
        <Skeleton />
      ) : !rows.length ? (
        <p>{t('auditEmpty')}</p>
      ) : (
        <>
          <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={t('audit')}>
            <table className="w-full min-w-xl text-left text-[15px]">
              <thead className="border-b border-line text-sm text-muted-strong">
                <tr>
                  {(['when', 'action', 'target', 'reason'] as const).map((k) => (
                    <th key={k} scope="col" className="py-3 pr-6 font-medium">
                      {t(k)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="py-3 pr-6 whitespace-nowrap tabular-nums">
                      {when.format(new Date(r.createdAt))}
                    </td>
                    <td className="py-3 pr-6">{r.action}</td>
                    <td className="py-3 pr-6">{r.targetType}</td>
                    <td className="py-3">{r.reason ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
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
      )}
    </>
  );
}
