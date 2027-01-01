'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Logo } from './logo';
import { useT } from './providers';

const COLUMNS = [
  [
    'footCustomer',
    [
      ['/explore', 'explore'],
      ['/live', 'liveQueue'],
      ['/bookings', 'myBookings'],
      ['/account', 'account'],
    ],
  ],
  [
    'footBusiness',
    [
      ['/for-businesses', 'forBusinesses'],
      ['/provider/new', 'registerBusiness'],
      ['/provider', 'business'],
    ],
  ],
  [
    'moreInfo',
    [
      ['/about', 'about'],
      ['/support', 'support'],
      ['/terms', 'terms'],
      ['/privacy', 'privacy'],
    ],
  ],
] as const;

export function Footer() {
  const { t } = useT();
  const path = usePathname();
  if (path.startsWith('/display/')) return null;
  const end = (
    <p className="mx-auto flex max-w-page flex-wrap justify-between gap-x-6 gap-y-1 px-4 py-5 sm:px-6">
      <span>© 2027 Kramik</span>
      <span>{t('footRegion')}</span>
    </p>
  );
  // Where people work all day, one line is enough.
  if (/^\/(admin|provider\/branches)(\/|$)/.test(path))
    return (
      <footer className="border-t border-line bg-white pb-20 text-sm text-muted-strong md:pb-0 print:hidden">
        {end}
      </footer>
    );
  return (
    <footer className="mt-16 border-t border-line bg-white pb-20 text-sm text-muted-strong md:pb-0 print:hidden">
      <div className="mx-auto grid max-w-page gap-x-8 gap-y-8 px-4 py-10 sm:grid-cols-2 sm:px-6 lg:grid-cols-4">
        <div className="space-y-3">
          <p className="text-ink">
            <Logo />
          </p>
          <p className="max-w-xs leading-relaxed">{t('footerNote')}</p>
        </div>
        {COLUMNS.map(([title, links]) => (
          <nav key={title} aria-label={t(title)}>
            <p className="font-medium text-ink">{t(title)}</p>
            <ul className="mt-1">
              {links.map(([href, label]) => (
                <li key={href}>
                  <Link
                    href={href}
                    className="inline-flex min-h-11 items-center underline-offset-4 hover:text-ink hover:underline"
                  >
                    {t(label)}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
      </div>
      <div className="border-t border-line">{end}</div>
    </footer>
  );
}
