'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useT } from './providers';

export function Footer() {
  const { t } = useT();
  if (usePathname().startsWith('/display/')) return null;
  return (
    <footer className="mt-16 border-t border-line pb-24 text-sm text-muted-strong md:pb-0 print:hidden">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-x-8 gap-y-1 px-4 py-4 sm:px-6">
        <p>{t('footerNote')}</p>
        <nav aria-label={t('moreInfo')} className="flex flex-wrap gap-x-6">
          {(
            [
              ['/about', 'about'],
              ['/for-businesses', 'forBusinesses'],
              ['/support', 'support'],
              ['/terms', 'terms'],
              ['/privacy', 'privacy'],
            ] as const
          ).map(([href, label]) => (
            <Link
              key={href}
              href={href}
              className="inline-flex min-h-11 items-center underline underline-offset-4"
            >
              {t(label)}
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}
