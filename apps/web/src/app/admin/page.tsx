'use client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useT } from '@/components/providers';
import { Alert, Button, Failure, SignInPrompt, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/hooks';

interface AuditPage {
  items: { id: string; createdAt: string; action: string; targetType: string; reason: string | null }[];
  nextCursor: string | null;
}

export default function AdminPage() {
  const { t, lang } = useT();
  const me = useMe();
  const q = useInfiniteQuery({
    queryKey: ['admin-audit'],
    queryFn: ({ pageParam }) => api<AuditPage>(`/admin/audit${pageParam ? `?cursor=${pageParam}` : ''}`),
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.nextCursor,
    enabled: !!me.data,
  });
  const when = new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  const rows = q.data?.pages.flatMap((p) => p.items);
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 md:py-14">
      <h1 className="mb-8 text-3xl font-medium tracking-tight">{t('audit')}</h1>
      {me.isError ? (
        <Failure error={me.error} retry={() => void me.refetch()} />
      ) : me.data === null ? (
        <SignInPrompt next="/admin" />
      ) : q.isError ? (
        q.error instanceof ApiError && q.error.status === 403 ? (
          <Alert>{t('noAccess')}</Alert>
        ) : (
          <Failure error={q.error} retry={() => void q.refetch()} />
        )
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
    </div>
  );
}
