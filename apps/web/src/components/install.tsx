'use client';
import { Smartphone } from 'lucide-react';
import { useInstall } from '@/lib/pwa';
import { useT } from './providers';
import { Button } from './ui';

/** Only where the browser can really do it, and never again once Kramik is installed. */
export function InstallNote() {
  const { t } = useT();
  const { way, install } = useInstall();
  if (way === 'no') return null;
  return (
    <section aria-labelledby="install" className="border-t border-line">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-8 gap-y-4 px-4 py-10 sm:px-6">
        <Smartphone aria-hidden className="size-8 shrink-0 text-brand" />
        <div className="min-w-0 flex-1 basis-72">
          <h2 id="install" className="text-xl font-medium">
            {t('installTitle')}
          </h2>
          <p className="mt-1 text-muted-strong">
            {t('installBody')} {way !== 'button' && t(way === 'ios' ? 'installIos' : 'installMenu')}
          </p>
        </div>
        {way === 'button' && <Button onClick={() => void install()}>{t('installButton')}</Button>}
      </div>
    </section>
  );
}
