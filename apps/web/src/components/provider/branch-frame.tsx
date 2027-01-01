'use client';
import type { ProviderBranchView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { useParams, usePathname } from 'next/navigation';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';
import { LogoMark } from '../logo';
import { useT } from '../providers';
import { Failure, NoAccess, PageHead, SideNav, Skeleton, Workspace } from '../ui';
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
  /** For things that belong to the whole business, not to one branch. */
  const everywhere = (permission: string) =>
    !!branch &&
    !!me.data?.memberships.some(
      (m) => m.businessId === branch.businessId && !m.branchId && m.permissions.includes(permission),
    );
  return { q, branch, can, everywhere };
}
const DAILY = ['queue', 'calendar', 'jobs', 'poster', 'payments', 'reports', 'reviews', 'cases'] as const;
const LABELS = {
  queue: 'queue',
  calendar: 'calendar',
  jobs: 'jobs',
  poster: 'poster',
  payments: 'payments',
  reports: 'reports',
  reviews: 'reviews',
  cases: 'complaints',
} as const;
/** The page this address belongs to. Anything else is a part of the set-up. */
const pageOf = (path: string, base: string) =>
  DAILY.find((s) => path === `${base}/${s}` || path.startsWith(`${base}/${s}/`));

function BranchNav({ id }: { id: string }) {
  const { t } = useT();
  const path = usePathname();
  const { branch, can, everywhere } = useBranch(id);
  const base = `/provider/branches/${id}`;
  const at = pageOf(path, base);
  const show = {
    queue: true,
    calendar: true,
    jobs: !!branch?.modes.includes('DROP_OFF'),
    poster: true,
    payments: can('payments.view'),
    reports: can('reports.view'),
    reviews: everywhere('reports.view') || everywhere('business.manage'),
    cases: everywhere('business.manage'),
  };
  return (
    <SideNav
      label={t('business')}
      items={[
        ...DAILY.filter((s) => show[s]).map((s) => ({
          href: `${base}/${s}`,
          label: t(LABELS[s]),
          current: s === at,
        })),
        ...(can('branch.settings') ? [{ href: `${base}/details`, label: t('setup'), current: !at }] : []),
      ]}
    />
  );
}
/** The links of one branch on the left. Also used by the set-up pages. */
export function BranchSpace({ id, children }: { id: string; children: ReactNode }) {
  const { t } = useT();
  const { branch } = useBranch(id);
  return (
    <Workspace
      head={
        <>
          <LogoMark className="size-8 shrink-0" />
          <div className="min-w-0">
            <p className="font-medium break-words">{branch?.businessName}</p>
            <p className="text-sm text-muted-strong">{branch && `${branch.name}, ${branch.locality}`}</p>
          </div>
        </>
      }
      nav={<BranchNav id={id} />}
      foot={t('pinNever')}
    >
      {children}
    </Workspace>
  );
}
function Inner({ children, bare }: { children: (b: ProviderBranchView) => ReactNode; bare?: boolean }) {
  const { t } = useT();
  const path = usePathname();
  const { id } = useParams<{ id: string }>();
  const { q, branch } = useBranch(id);
  const body = (content: ReactNode) => <div className="mx-auto max-w-page px-4 py-8 sm:px-6">{content}</div>;
  if (q.isError) return body(<Failure error={q.error} retry={() => void q.refetch()} />);
  if (!q.data) return body(<Skeleton rows={5} />);
  if (!branch) return body(<NoAccess />);
  return (
    <BranchSpace id={id}>
      {!bare && <PageHead title={t(LABELS[pageOf(path, `/provider/branches/${id}`) ?? 'queue'])} />}
      {children(branch)}
    </BranchSpace>
  );
}
/** The frame shared by the pages staff use every day. */
export function BranchFrame(p: {
  children: (b: ProviderBranchView) => ReactNode;
  /** The page shows its own name, with buttons next to it. */
  bare?: boolean;
}) {
  const path = usePathname();
  return (
    <Gate next={path} framed>
      <Inner {...p} />
    </Gate>
  );
}
