'use client';
import type { ProviderBranchView, ProviderBusinessView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { Gate, StatusBadge } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { buttonClass, Failure, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

function List() {
  const { t } = useT();
  const me = useMe();
  const mine = useQuery({
    queryKey: ['provider-businesses'],
    queryFn: () => api<ProviderBusinessView[]>('/provider/businesses'),
  });
  const all = useQuery({
    queryKey: ['provider-branches'],
    queryFn: () => api<ProviderBranchView[]>('/provider/branches'),
  });
  const failed = mine.isError ? mine : all.isError ? all : null;
  if (failed) return <Failure error={failed.error} retry={() => void failed.refetch()} />;
  if (!mine.data || !all.data) return <Skeleton />;
  // Branches where this person works but does not own the business.
  const staffed = all.data.filter((b) => !mine.data.some((m) => m.id === b.businessId));
  const queueLink = (b: ProviderBranchView) => (
    <Link
      key={b.id}
      href={`/provider/branches/${b.id}/queue`}
      className={buttonClass()}
      aria-label={`${t('openQueue')}: ${b.businessName}, ${b.name}`}
    >
      {t('openQueue')}
    </Link>
  );
  const maySetUp = (b: ProviderBranchView) =>
    me.data?.memberships.some(
      (m) =>
        m.businessId === b.businessId &&
        (!m.branchId || m.branchId === b.id) &&
        m.permissions.includes('branch.settings'),
    );
  return (
    <div className="space-y-8">
      {!mine.data.length && !staffed.length && (
        <p className="text-lg text-muted-strong">{t('noBusinesses')}</p>
      )}
      <ul className="divide-y divide-line border-y border-line empty:hidden">
        {mine.data.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-3 py-5">
            <div className="mr-auto min-w-0">
              <h2 className="text-lg font-medium">
                {b.name} <StatusBadge status={b.status} />
              </h2>
              <p className="text-muted-strong">
                {b.branches.map((x) => `${x.name}, ${x.locality}`).join('; ')}
              </p>
            </div>
            {/* With several branches, each has its own button on the business page. */}
            {b.status === 'VERIFIED' &&
              b.branches.length === 1 &&
              all.data.filter((x) => x.businessId === b.id && x.active).map(queueLink)}
            <Link
              href={`/provider/businesses/${b.id}`}
              className={buttonClass('secondary')}
              aria-label={`${t('setup')}: ${b.name}`}
            >
              {t('setup')}
            </Link>
          </li>
        ))}
        {staffed.map((b) => (
          <li key={b.id} className="flex flex-wrap items-center gap-3 py-5">
            <div className="mr-auto min-w-0">
              <h2 className="text-lg font-medium">
                {b.businessName} <StatusBadge status={b.verificationStatus} />
              </h2>
              <p className="text-muted-strong">
                {b.name}, {b.locality}, {b.city}
              </p>
            </div>
            {b.active && queueLink(b)}
            {maySetUp(b) && (
              <Link
                href={`/provider/branches/${b.id}`}
                className={buttonClass('secondary')}
                aria-label={`${t('setup')}: ${b.businessName}, ${b.name}`}
              >
                {t('setup')}
              </Link>
            )}
          </li>
        ))}
      </ul>
      <Link href="/provider/new" className={buttonClass()}>
        {t('registerBusiness')}
      </Link>
    </div>
  );
}
export default function ProviderPage() {
  const { t } = useT();
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 md:py-14">
      <h1 className="mb-8 text-3xl font-medium tracking-tight">{t('yourBusinesses')}</h1>
      <Gate next="/provider">
        <List />
      </Gate>
    </div>
  );
}
