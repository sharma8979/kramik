'use client';
import Link from 'next/link';
import { useInstall } from '@/lib/pwa';
import { useT } from './providers';
import { Button, buttonClass } from './ui';

/** Offers to install only where the browser can really do it, and never again once Kramik is installed. */
export function InstallNote() {
  const { t } = useT();
  const { way, install } = useInstall();
  return (
    <div className="mx-auto max-w-page px-4 pb-4 sm:px-6">
      <section
        aria-labelledby="install"
        className="night flex flex-wrap items-center justify-between gap-x-10 gap-y-6 rounded-2xl px-6 py-10 sm:px-10 sm:py-12"
      >
        <div className="min-w-0 flex-1 basis-80">
          <h2 id="install" className="title">
            {t(way === 'no' ? 'nightTitle' : 'installTitle')}
          </h2>
          <p className="mt-2 max-w-xl text-night-text">
            {t(way === 'no' ? 'nightBody' : 'installBody')}{' '}
            {(way === 'ios' || way === 'menu') && t(way === 'ios' ? 'installIos' : 'installMenu')}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <Link href="/live" className={buttonClass('primary', 'min-h-12 focus-visible:outline-white')}>
            {t('liveQueue')}
          </Link>
          {way === 'button' && (
            <Button
              className="min-h-12 border border-white/30 bg-transparent hover:bg-white/10 focus-visible:outline-white"
              onClick={() => void install()}
            >
              {t('installButton')}
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}
