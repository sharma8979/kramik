'use client';
import type { ProviderBranchView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams, usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { useT } from '../providers';
import { Alert, buttonClass, cn, Failure, Skeleton } from '../ui';
import { Gate } from './common';

export function useBranch(id: string) {
  const me = useMe();
  const q = useQuery({
    queryKey: ['provider-branches'],
    queryFn: () => api<ProviderBranchView[]>('/provider/branches'),
    enabled: !!me.data,
  });
  const branch = q.data?.find((b) => b.id === id);
  const can = (permission: string) =>
    !!branch &&
    !!me.data?.memberships.some(
      (m) =>
        m.businessId === branch.businessId &&
        (!m.branchId || m.branchId === id) &&
        m.permissions.includes(permission),
    );
  return { q, branch, can };
}
export function BranchNav({ id, className }: { id: string; className?: string }) {
  const { t } = useT();
  const path = usePathname();
  const { branch, can } = useBranch(id);
  const base = `/provider/branches/${id}`;
  const daily = ['queue', 'calendar', 'jobs', 'poster'].some((s) => path === `${base}/${s}`);
  return (
    <nav aria-label={t('business')} className={cn('-mx-4 overflow-x-auto px-4 print:hidden', className)}>
      <ul className="flex gap-1">
        {[
          { href: `${base}/queue`, label: t('queue'), show: true },
          { href: `${base}/calendar`, label: t('calendar'), show: true },
          { href: `${base}/jobs`, label: t('jobs'), show: !!branch?.modes.includes('DROP_OFF') },
          { href: `${base}/poster`, label: t('poster'), show: true },
          { href: `${base}/details`, label: t('setup'), show: can('branch.settings') },
        ]
          .filter((l) => l.show)
          .map((l) => ({ ...l, current: path === l.href || (!daily && l.href.endsWith('/details')) }))
          .map((l) => (
            <li key={l.href}>
              <Link
                href={l.href}
                aria-current={l.current ? 'page' : undefined}
                className={cn(
                  buttonClass('ghost', 'px-3.5 whitespace-nowrap'),
                  l.current && 'bg-brand-soft text-brand-dark',
                )}
              >
                {l.label}
              </Link>
            </li>
          ))}
      </ul>
    </nav>
  );
}
function Inner({ children }: { children: (b: ProviderBranchView) => ReactNode }) {
  const { t } = useT();
  const { id } = useParams<{ id: string }>();
  const { q, branch } = useBranch(id);
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton rows={5} />;
  if (!branch) return <Alert>{t('noAccess')}</Alert>;
  return (
    <>
      <p className="text-muted-strong print:hidden">
        {branch.name}, {branch.locality}
      </p>
      <h1 className="text-3xl font-medium tracking-tight print:hidden">{branch.businessName}</h1>
      <BranchNav id={id} className="mt-4 mb-8" />
      {children(branch)}
    </>
  );
}
/** The frame shared by the pages staff use every day. */
export function BranchFrame({ children }: { children: (b: ProviderBranchView) => ReactNode }) {
  const path = usePathname();
  return (
    <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 md:py-12 print:p-0">
      <Gate next={path}>
        <Inner>{children}</Inner>
      </Gate>
    </div>
  );
}
