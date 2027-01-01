'use client';
import { Building2, CalendarCheck, Home, Search, Shield, User, WifiOff } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { api } from '@/lib/api';
import { useMe, useOnline, useParty } from '@/lib/hooks';
import { LANG_COOKIE } from '@/lib/i18n';
import { languageChanged, useNewVersion } from '@/lib/pwa';
import { dropSnapshots } from '@/lib/snapshot';
import { MessageBell } from './notices';
import { useT } from './providers';
import { buttonClass, cn } from './ui';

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
  const links = [
    { href: '/', label: t('home'), icon: Home, show: true },
    { href: '/explore', label: t('explore'), icon: Search, show: true },
    { href: '/bookings', label: t('bookings'), icon: CalendarCheck, show: true },
    {
      href: '/provider',
      label: t('business'),
      icon: Building2,
      show: !!me?.memberships.some((m) => m.businessId),
    },
    {
      href: '/admin',
      label: t('admin'),
      icon: Shield,
      show: !!me?.memberships.some((m) => m.permissions.some((p) => p.startsWith('platform.'))),
    },
    { href: '/account', label: t('account'), icon: User, show: !!me },
  ].filter((l) => l.show);
  const isAt = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));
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
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:p-3"
      >
        {t('skip')}
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-6xl items-center gap-3 px-4 sm:px-6">
          <Link href="/" className="mr-auto text-xl font-semibold tracking-tight">
            Kramik
          </Link>
          <nav aria-label="Primary" className="hidden gap-1 md:flex">
            {links.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                aria-current={isAt(l.href) ? 'page' : undefined}
                className={cn(
                  buttonClass('ghost', 'px-3.5'),
                  isAt(l.href) && 'bg-brand-soft text-brand-dark',
                )}
              >
                {l.label}
              </Link>
            ))}
          </nav>
          <select
            aria-label={t('language')}
            value={lang}
            onChange={(e) => setLang(e.target.value)}
            className="h-11 rounded-lg border border-control bg-white px-2 text-sm"
          >
            <option value="en" lang="en">
              English
            </option>
            <option value="hi" lang="hi">
              हिन्दी
            </option>
          </select>
          <MessageBell />
          {!isPending && !me && path !== '/auth' && (
            <Link href="/auth" className={buttonClass('primary', 'px-4 whitespace-nowrap')}>
              {t('signIn')}
            </Link>
          )}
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
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-white pb-[env(safe-area-inset-bottom)] md:hidden"
      >
        {links.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            aria-current={isAt(href) ? 'page' : undefined}
            className={cn(
              'flex min-h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted-strong',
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
