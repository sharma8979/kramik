'use client';
import { usePathname } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { SecondStepGate } from '@/components/admin/second-step';
import { LogoMark } from '@/components/logo';
import { Gate } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { NoAccess, SideNav, Skeleton, Workspace } from '@/components/ui';
import { useMe } from '@/lib/hooks';

const PAGES = [
  ['/admin/overview', 'overview', ['platform.overview']],
  ['/admin/verification', 'verification', ['platform.verification']],
  ['/admin/businesses', 'businesses', ['platform.businesses']],
  ['/admin/bookings', 'bookings', ['platform.businesses', 'platform.support']],
  ['/admin/customers', 'customers', ['platform.businesses', 'platform.support']],
  ['/admin/cases', 'cases', ['platform.support', 'platform.finance']],
  ['/admin/reviews', 'reviews', ['platform.support']],
  ['/admin/finance', 'finance', ['platform.finance']],
  ['/admin/categories', 'adminCategories', ['platform.categories']],
  ['/admin/health', 'health', ['platform.health']],
  ['/admin/settings', 'platformSettings', ['platform.settings']],
  ['/admin/audit', 'audit', ['platform.audit']],
] as const;

const plain = 'mx-auto max-w-page px-4 py-10 sm:px-6';
/** Shows only the pages this role can use. The API checks the same permissions on every request. */
function Shell({ children }: { children: ReactNode }) {
  const { t } = useT();
  const path = usePathname();
  const router = useRouter();
  const mine = new Set(useMe().data?.memberships.flatMap((m) => m.permissions));
  const staff = [...mine].some((p) => p.startsWith('platform.'));
  const pages = PAGES.filter(([, , anyOf]) => anyOf.some((p) => mine.has(p)));
  const current = pages.find(([href]) => path.startsWith(href));
  const first = pages[0]?.[0];
  const redirect = path === '/admin' && first;
  useEffect(() => {
    if (redirect) router.replace(redirect);
  }, [redirect, router]);
  if (redirect || !current)
    return (
      <div className={plain}>{redirect ? <Skeleton /> : <NoAccess nothing={staff && !pages.length} />}</div>
    );
  return (
    <Workspace
      head={
        <>
          <LogoMark className="size-8 shrink-0" />
          <p className="font-medium">{t('platformTeam')}</p>
        </>
      }
      nav={
        <SideNav
          label={t('admin')}
          items={pages.map(([href, label]) => ({ href, label: t(label), current: href === current[0] }))}
        />
      }
      foot={t('adminFoot')}
    >
      {children}
    </Workspace>
  );
}
export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <Gate next="/admin" framed>
      <SecondStepGate className={plain}>
        <Shell>{children}</Shell>
      </SecondStepGate>
    </Gate>
  );
}
