'use client';
import type { CustomerRow, Page } from '@kramik/shared';
import { useState } from 'react';
import { PageTitle, ReasonForm } from '@/components/admin/common';
import { More, usePages } from '@/components/pages';
import { text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Badge, Button, Failure, Field, Skeleton } from '@/components/ui';
import { dateTime } from '@/lib/format';
import { useMe } from '@/lib/hooks';

export default function CustomersPage() {
  const { t, lang } = useT();
  const mayBlock = useMe().data?.memberships.some((m) => m.permissions.includes('platform.businesses'));
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const { q, items } = usePages<Page<CustomerRow>>(`/admin/customers?q=${encodeURIComponent(search)}`, [
    'admin-customers',
    search,
  ]);
  return (
    <>
      <PageTitle note={t('customersNote')}>{t('customers')}</PageTitle>
      <form
        role="search"
        className="mb-6 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setSearch(text(new FormData(e.currentTarget), 'q'));
        }}
      >
        <div className="min-w-0 flex-1 basis-64">
          <Field name="q" type="search" label={t('findCustomer')} maxLength={80} />
        </div>
        <Button type="submit" className="min-h-12">
          {t('search')}
        </Button>
      </form>
      {!items ? (
        q.isError ? (
          <Failure error={q.error} retry={() => void q.refetch()} />
        ) : (
          <Skeleton />
        )
      ) : !items.length ? (
        <p className="text-muted-strong">{t('nothingFound')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {items.map((u) => {
            const name = u.name ?? t('noName');
            const action = u.status === 'SUSPENDED' ? 'restore' : 'suspend';
            return (
              <li key={u.id} className="space-y-4 py-4">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="mr-auto min-w-0">
                    <p className="font-medium">
                      {name} {u.status !== 'ACTIVE' && <Badge tone="warn">{t(`acct_${u.status}`)}</Badge>}
                    </p>
                    <p className="text-sm text-muted-strong tabular-nums">
                      {[
                        u.phoneMasked,
                        t('customerCounts', { n: u.bookings, m: u.noShows }),
                        dateTime(u.createdAt, lang, 'date'),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  {mayBlock && u.status !== 'DELETED' && open !== u.id && (
                    <Button
                      variant="ghost"
                      aria-label={`${t(`acct_${action}`)}: ${name}`}
                      onClick={() => setOpen(u.id)}
                    >
                      {t(`acct_${action}`)}
                    </Button>
                  )}
                </div>
                {open === u.id && (
                  <ReasonForm
                    path={`/admin/customers/${u.id}/${action}`}
                    note={action === 'suspend' ? t('acctSuspendNote') : undefined}
                    submit={t(`acct_${action}`)}
                    refresh={[['admin-customers']]}
                    onClose={() => setOpen(null)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      <More q={q} />
    </>
  );
}
