'use client';
import type { AdminBusinessView, Page } from '@kramik/shared';
import { VERIFICATION_STATUSES } from '@kramik/shared/values';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { FormError, StatusBadge, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Badge, Button, Failure, Field, Select, Skeleton, TextArea } from '@/components/ui';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';

function Change({ b, done }: { b: AdminBusinessView; done: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const action = b.status === 'SUSPENDED' ? 'REACTIVATE' : 'SUSPEND';
  const { save, busy, fieldError, formError } = useSave(() => {
    void qc.invalidateQueries({ queryKey: ['admin-businesses'] });
    done();
  });
  return (
    <form
      className="mt-4 max-w-xl space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save(`/admin/businesses/${b.id}/status`, {
          action,
          reason: text(new FormData(e.currentTarget), 'reason'),
        });
      }}
    >
      {action === 'SUSPEND' && <p className="text-muted-strong">{t('suspendNote')}</p>}
      <TextArea
        name="reason"
        label={t('reasonAudit')}
        required
        minLength={10}
        maxLength={500}
        error={fieldError('reason')}
      />
      <FormError error={formError} />
      <div className="flex gap-3">
        <Button type="submit" busy={busy}>
          {t('confirm')}
        </Button>
        <Button variant="ghost" onClick={done}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
export default function BusinessesPage() {
  const { t } = useT();
  const [filter, setFilter] = useState({ q: '', status: '' });
  const [open, setOpen] = useState<string | null>(null);
  const q = useInfiniteQuery({
    queryKey: ['admin-businesses', filter],
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
      if (pageParam) p.set('cursor', pageParam);
      return api<Page<AdminBusinessView>>(`/admin/businesses?${p}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (p) => p.nextCursor,
  });
  const rows = q.data?.pages.flatMap((p) => p.items);
  return (
    <>
      <h1 className="mb-6 text-3xl font-medium tracking-tight">{t('businesses')}</h1>
      <form
        role="search"
        className="mb-6 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter({ ...filter, q: text(new FormData(e.currentTarget), 'q') });
        }}
      >
        <div className="min-w-0 flex-1 basis-56">
          <Field name="q" type="search" label={t('businessName')} />
        </div>
        <div className="w-44">
          <Select
            label={t('status')}
            value={filter.status}
            onChange={(e) => setFilter({ ...filter, status: e.target.value })}
          >
            <option value="">{t('allStatuses')}</option>
            {VERIFICATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`status_${s}`)}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" className="min-h-12">
          {t('search')}
        </Button>
      </form>
      {q.isError && !rows ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !rows ? (
        <Skeleton />
      ) : !rows.length ? (
        <p className="text-muted-strong">{t('queueEmpty')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {rows.map((b) => (
            <li key={b.id} className="py-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="mr-auto min-w-0">
                  <h2 className="font-medium">
                    {b.name} {b.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
                  </h2>
                  <p className="text-muted-strong">
                    {b.categoryName}
                    {b.locality && `, ${b.locality}`}
                  </p>
                </div>
                <StatusBadge status={b.status} />
                {(b.status === 'VERIFIED' || b.status === 'SUSPENDED') && open !== b.id && (
                  <Button
                    variant="ghost"
                    aria-label={`${t(b.status === 'VERIFIED' ? 'SUSPEND' : 'REACTIVATE')}: ${b.name}`}
                    onClick={() => setOpen(b.id)}
                  >
                    {t(b.status === 'VERIFIED' ? 'SUSPEND' : 'REACTIVATE')}
                  </Button>
                )}
              </div>
              {open === b.id && <Change b={b} done={() => setOpen(null)} />}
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
