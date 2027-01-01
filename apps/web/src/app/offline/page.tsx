'use client';
import { WifiOff } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useT } from '@/components/providers';
import { Button, Section } from '@/components/ui';
import { dayAndTime } from '@/lib/format';
import { snapshots, type Snapshot } from '@/lib/snapshot';

/** Where the person wanted to go. Only an address inside Kramik counts. */
const wanted = () => {
  const from = new URLSearchParams(location.search).get('from') ?? '/';
  return /^\/(?![/\\])/.test(from) && !from.startsWith('/offline') ? from : '/';
};
/** Stored on the device by the service worker, and shown when a page cannot be loaded. */
export default function OfflinePage() {
  const { t, lang } = useT();
  const [saved, setSaved] = useState<Snapshot[]>([]);
  const [now, setNow] = useState(0);
  useEffect(() => {
    // Only the device knows these, so they cannot be part of the stored page.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaved(snapshots());
    setNow(Date.now());
    const back = () => location.replace(wanted());
    addEventListener('online', back);
    return () => removeEventListener('online', back);
  }, []);
  const at = (iso: string, zone: string) => dayAndTime(iso, lang, zone, now, t);
  return (
    <div className="mx-auto max-w-2xl space-y-10 px-4 py-14 sm:px-6 md:py-20">
      <header className="space-y-4">
        <WifiOff aria-hidden className="size-8 text-muted" />
        <h1 className="text-3xl font-medium tracking-tight">{t('offlineTitle')}</h1>
        <p className="text-lg text-muted-strong">{t('offlineBody')}</p>
        <Button onClick={() => location.replace(wanted())}>{t('retry')}</Button>
      </header>
      {saved.length > 0 && (
        <Section id="last-known" title={t('lastKnown')}>
          <p className="mb-4 rounded-lg bg-warn-soft px-4 py-3 text-warn-ink">{t('lastKnownNote')}</p>
          <ul className="divide-y divide-line border-y border-line">
            {saved.map((s) => (
              <li key={s.id} className="py-4">
                <p className="font-medium">{s.shop}</p>
                <p className="text-muted-strong">{s.place}</p>
                <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
                  <dt className="text-muted-strong">{t('yourToken')}</dt>
                  <dd className="tabular-nums">{s.token}</dd>
                  <dt className="text-muted-strong">{t('status')}</dt>
                  <dd>{t(`st_${s.status}`)}</dd>
                  {s.start && (
                    <>
                      <dt className="text-muted-strong">{t(s.fixed ? 'bookedTime' : 'estStart')}</dt>
                      <dd className="tabular-nums">{at(s.start, s.timezone)}</dd>
                    </>
                  )}
                  <dt className="text-muted-strong">{t('reference')}</dt>
                  <dd>{s.reference}</dd>
                  <dt className="text-muted-strong">{t('lastKnownAt')}</dt>
                  <dd className="tabular-nums">{at(s.savedAt, s.timezone)}</dd>
                </dl>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}
