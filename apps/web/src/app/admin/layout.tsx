'use client';
import { usePathname } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Gate } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Alert, SideNav, Skeleton } from '@/components/ui';
import { useMe } from '@/lib/hooks';

const PAGES = [
  ['/admin/verification', 'verification', 'platform.verification'],
  ['/admin/businesses', 'businesses', 'platform.businesses'],
  ['/admin/categories', 'adminCategories', 'platform.categories'],
  ['/admin/audit', 'audit', 'platform.audit'],
] as const;

/** Shows only the pages this role can use. The API checks the same permissions on every request. */
function Shell({ children }: { children: ReactNode }) {
  const { t } = useT();
  const path = usePathname();
  const router = useRouter();
  const mine = new Set(useMe().data?.memberships.flatMap((m) => m.permissions));
  const staff = [...mine].some((p) => p.startsWith('platform.'));
  const pages = PAGES.filter(([, , p]) => mine.has(p));
  const current = pages.find(([href]) => path.startsWith(href));
  const first = pages[0]?.[0];
  const redirect = path === '/admin' && first;
  useEffect(() => {
    if (redirect) router.replace(redirect);
  }, [redirect, router]);
  if (redirect) return <Skeleton />;
  if (!current) return <Alert>{t(staff && !pages.length ? 'adminNothing' : 'noAccess')}</Alert>;
  return (
    <div className="gap-10 md:flex">
      <SideNav
        label={t('admin')}
        items={pages.map(([href, label]) => ({ href, label: t(label), current: href === current[0] }))}
      />
      <div className="mt-6 min-w-0 flex-1 md:mt-0">{children}</div>
    </div>
  );
}
export default function AdminLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 md:py-14">
      <Gate next="/admin">
        <Shell>{children}</Shell>
      </Gate>
    </div>
  );
}
