'use client';
import { Building2, CalendarCheck, Home, Radio, Search, Shield, User, WifiOff } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { api } from '@/lib/api';
import { useMe, useOnline, useParty } from '@/lib/hooks';
import { LANG_COOKIE } from '@/lib/i18n';
import { languageChanged, useNewVersion } from '@/lib/pwa';
import { dropSnapshots } from '@/lib/snapshot';
import { Logo } from './logo';
import { MessageBell } from './notices';
import { PlacePicker } from './place-picker';
import { useT } from './providers';
import { buttonClass, cn } from './ui';

/** One booking, with everything that belongs to it, is the live turn. The list, its receipts and so on are not. */
const ONE_TURN = /^\/bookings\/[^/]+$/;
/** These pages have a place picker of their own, or no use for one. */
const NO_PLACE = /^\/(explore|categories|provider|admin)(\/|$)/;

export function Header() {
  const { t, lang } = useT();
  const { data: me, isPending } = useMe();
  const { guest, known, ready } = useParty();
  // The session ended elsewhere, or by itself. What was kept for offline use ends with it.
  useEffect(() => {
    if (ready && !known) dropSnapshots();
  }, [ready, known]);
  const online = useOnline();
  const newer = useNewVersion();
  const path = usePathname();
  const router = useRouter();
  const shop = !!me?.memberships.some((m) => m.businessId);
  const platform = !!me?.memberships.some((m) => m.permissions.some((p) => p.startsWith('platform.')));
  const isAt = (href: string) =>
    href === '/'
      ? path === '/'
      : href === '/live'
        ? path === '/live' || ONE_TURN.test(path)
        : href === '/bookings'
          ? path.startsWith(href) && !ONE_TURN.test(path)
          : path.startsWith(href);
  const work = [
    { href: '/provider', label: t('business'), icon: Building2, show: shop },
    { href: '/admin', label: t('admin'), icon: Shield, show: platform },
  ].filter((l) => l.show);
  const wide: { href: string; label: string; extra?: boolean }[] = [
    { href: '/explore', label: t('explore') },
    { href: '/#how', label: t('how'), extra: true },
    { href: '/bookings', label: t('myBookings') },
    { href: '/live', label: t('liveQueue') },
    ...work,
  ];
  // Six at most. Someone with a business needs its link more than Home, which the name at the top leads to as well.
  const narrow = [
    ...(work.length ? [] : [{ href: '/', label: t('home'), icon: Home }]),
    { href: '/explore', label: t('explore'), icon: Search },
    { href: '/live', label: t('liveQueue'), icon: Radio },
    { href: '/bookings', label: t('bookings'), icon: CalendarCheck },
    ...work,
    { href: '/account', label: t('account'), icon: User },
  ];
  const setLang = (v: string) => {
    document.cookie = `${LANG_COOKIE}=${v}; path=/; max-age=31536000; samesite=lax`;
    // Remember the choice for the next device. The cookie already applies here, so a failure can be ignored.
    if (me) void api('/me', 'PATCH', { language: v }).catch(() => undefined);
    else if (guest) void api('/notification-preferences', 'PATCH', { language: v }).catch(() => undefined);
    languageChanged();
    router.refresh();
  };
  // The lobby screen shows tokens to a whole room, so it has no menu and no personal links.
  if (path.startsWith('/display/')) return null;
  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-xl focus:bg-white focus:p-3"
      >
        {t('skip')}
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-white print:hidden">
        <div className="mx-auto flex h-16 max-w-page items-center gap-2 px-4 sm:px-6 lg:gap-3">
          <Link href="/" className="shrink-0 rounded-lg">
            <Logo />
          </Link>
          {!NO_PLACE.test(path) && (
            <PlacePicker className="ml-3 hidden max-w-52 rounded-full px-4 text-sm font-normal text-muted-strong xl:inline-flex" />
          )}
          <nav aria-label="Primary" className="mx-auto hidden md:flex lg:gap-1">
            {wide.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                aria-current={isAt(l.href) ? 'page' : undefined}
                className={cn(
                  buttonClass('ghost', 'px-2.5 font-normal whitespace-nowrap lg:px-3.5'),
                  l.extra && 'hidden lg:inline-flex',
                  isAt(l.href) && 'font-medium text-brand hover:text-brand-dark',
                )}
              >
                {l.label}
              </Link>
            ))}
          </nav>
          <span className="mr-auto md:hidden" />
          <select
            aria-label={t('language')}
            value={lang}
            onChange={(e) => setLang(e.target.value)}
            className="h-11 min-w-0 rounded-xl border border-line bg-white px-2 text-sm"
          >
            <option value="en" lang="en">
              English
            </option>
            <option value="hi" lang="hi">
              हिन्दी
            </option>
          </select>
          <MessageBell />
          {me && (
            <Link
              href="/account"
              aria-label={t('account')}
              aria-current={isAt('/account') ? 'page' : undefined}
              className={cn(
                buttonClass('ghost', 'hidden size-11 shrink-0 px-0 md:inline-flex'),
                isAt('/account') && 'text-brand',
              )}
            >
              <User aria-hidden className="size-5" />
            </Link>
          )}
          {!isPending && !me && path !== '/auth' && (
            <Link href="/auth" className={buttonClass('secondary', 'px-3.5 whitespace-nowrap sm:px-4')}>
              {t('signIn')}
            </Link>
          )}
          <Link href="/explore" className={buttonClass('primary', 'hidden whitespace-nowrap lg:inline-flex')}>
            {t('bookSlot')}
          </Link>
        </div>
      </header>
      {!online && (
        <p
          role="status"
          className="flex items-center justify-center gap-2 bg-warn-soft px-4 py-2 text-sm text-warn-ink"
        >
          <WifiOff aria-hidden className="size-4 shrink-0" /> {t('offline')}
        </p>
      )}
      {newer && (
        <p
          role="status"
          className="flex flex-wrap items-center justify-center gap-x-3 bg-brand-soft px-4 py-1 text-sm text-brand-dark"
        >
          {t('newVersion')}
          <button
            type="button"
            className="min-h-11 px-2 font-medium underline underline-offset-4"
            onClick={() => window.location.reload()}
          >
            {t('reload')}
          </button>
        </p>
      )}
      <nav
        aria-label="Primary mobile"
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-white pb-[env(safe-area-inset-bottom)] md:hidden print:hidden"
      >
        {narrow.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={isAt(href) ? 'page' : undefined}
            className={cn(
              'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-center text-xs leading-tight text-muted-strong',
              isAt(href) && 'font-medium text-brand-dark',
            )}
          >
            <Icon aria-hidden className="size-5" /> {label}
          </Link>
        ))}
      </nav>
    </>
  );
}
