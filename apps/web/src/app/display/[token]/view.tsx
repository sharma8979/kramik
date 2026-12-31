'use client';
import type { DisplayView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { Maximize, Volume2, VolumeX } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/components/providers';
import { Qr } from '@/components/qr';
import { Badge, Button, cn, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { clock } from '@/lib/format';
import { useOnline, useServerNow } from '@/lib/hooks';
import { LANG_COOKIE } from '@/lib/i18n';
import { pollEvery, useLive } from '@/lib/live';

/** Reads new calls aloud, only after someone at the shop turned it on. Nothing is read out for calls already shown. */
function useVoice(d: DisplayView | undefined, on: boolean) {
  const { t, lang } = useT();
  const heard = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!d) return;
    const called = d.serving.filter((s) => s.state === 'CALLED');
    const now = new Set(called.map((s) => `${s.token} ${s.station}`));
    const fresh = heard.current ? called.filter((s) => !heard.current!.has(`${s.token} ${s.station}`)) : [];
    heard.current = now;
    if (!on || d.stale) return;
    for (const s of fresh) {
      const u = new SpeechSynthesisUtterance(t('announce', { n: s.token, who: s.station }));
      u.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
      speechSynthesis.speak(u);
    }
  }, [d, on, t, lang]);
}

/** For a television or tablet in the shop. Tokens only; it never learns a name, a number or a service. */
export function Display() {
  const { t, lang } = useT();
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const online = useOnline();
  const [live, setLive] = useState(false);
  const [voice, setVoice] = useState(false);
  const q = useQuery({
    queryKey: ['display', token],
    queryFn: () => api<DisplayView>(`/displays/${encodeURIComponent(token)}`),
    // The arrival code changes every minute, so it is fetched well before the old one ends.
    refetchInterval: () => Math.min(20_000, pollEvery(live)),
    retry: false,
  });
  const gone = q.error instanceof ApiError && q.error.status === 404;
  useLive(gone ? null : { kind: 'display', token }, () => q.refetch(), setLive);
  const d = gone ? undefined : q.data;
  useVoice(d, voice);
  const now = useServerNow(d?.now, q.dataUpdatedAt);
  if (gone)
    return (
      <div className="mx-auto max-w-xl px-6 py-24 text-center">
        <h1 className="text-3xl font-medium tracking-tight">{t('displayOff')}</h1>
        <p className="mt-2 text-lg text-muted-strong">{t('displayOffBody')}</p>
      </div>
    );
  if (!d)
    return (
      <div className="p-8">
        {q.isError ? <p className="text-xl text-warn-ink">{t('displayWaiting')}</p> : <Skeleton rows={5} />}
      </div>
    );
  const lost = !online || q.isError;
  const codeWorks = !lost && Date.parse(d.checkIn.expiresAt) > now;
  const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;
  return (
    <div className="flex min-h-dvh flex-col gap-8 p-5 sm:p-8 lg:p-10">
      <header className="flex flex-wrap items-start justify-between gap-x-8 gap-y-2">
        <div>
          <h1 className="text-3xl font-medium tracking-tight lg:text-5xl">{d.businessName}</h1>
          <p className="flex flex-wrap items-center gap-3 text-lg text-muted-strong lg:text-2xl">
            {d.branchName}
            {d.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
          </p>
        </div>
        <p className="text-3xl font-medium tabular-nums lg:text-5xl">{clock(now, lang, d.timezone)}</p>
      </header>
      {(lost || d.stale || !['OPEN', 'BUSY'].includes(d.availability)) && (
        <p role="status" className="rounded-xl bg-warn-soft px-5 py-4 text-xl text-warn-ink lg:text-2xl">
          {lost
            ? t('displayLost', { time: clock(d.now, lang, d.timezone) })
            : d.stale
              ? t('displayStale')
              : t(`avail_${d.availability}`)}
        </p>
      )}
      <div className="grid flex-1 content-start gap-10 lg:grid-cols-[1.6fr_1fr]">
        <section aria-labelledby="serving" aria-live="polite">
          <h2 id="serving" className="mb-4 text-2xl font-medium lg:text-3xl">
            {t('nowServing')}
          </h2>
          {d.serving.length ? (
            <ul className="grid gap-4 sm:grid-cols-2">
              {d.serving.map((s) => (
                <li
                  key={s.token}
                  className={cn(
                    'rounded-2xl border-2 border-line p-5 lg:p-7',
                    s.state === 'CALLED' && 'border-brand bg-brand-soft',
                  )}
                >
                  <p className="text-7xl leading-none font-medium tracking-tight tabular-nums lg:text-9xl">
                    <span className="sr-only">{t('tokenLabel')} </span>
                    {s.token}
                  </p>
                  <p className="mt-3 text-xl lg:text-3xl">{s.station}</p>
                  <p
                    className={cn(
                      'text-lg lg:text-2xl',
                      s.state === 'CALLED' ? 'font-medium text-brand-dark' : 'text-muted-strong',
                    )}
                  >
                    {t(s.state === 'CALLED' ? 'pleaseCome' : 'beingServed')}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-2xl border-2 border-line p-7 text-xl text-muted-strong lg:text-2xl">
              {t('nobodyServed')}
            </p>
          )}
        </section>
        <div className="space-y-8">
          <section aria-labelledby="next">
            <h2 id="next" className="mb-3 text-2xl font-medium lg:text-3xl">
              {t('nextUp')}
            </h2>
            {d.next.length ? (
              <ol className="flex flex-wrap gap-x-8 gap-y-2 text-5xl font-medium tabular-nums lg:text-6xl">
                {d.next.map((n) => (
                  <li key={n.token}>{n.token}</li>
                ))}
              </ol>
            ) : (
              <p className="text-xl text-muted-strong">{t(d.stale ? 'askStaff' : 'nobodyNext')}</p>
            )}
            {d.upcoming.length > 0 && (
              <p className="mt-4 text-2xl text-muted-strong tabular-nums">
                {t('afterThat')} {d.upcoming.join(', ')}
              </p>
            )}
          </section>
          <section
            aria-labelledby="arrived"
            className="flex items-center gap-5 rounded-2xl border-2 border-line p-5"
          >
            {codeWorks && (
              <Qr
                value={`${window.location.origin}${d.checkIn.path}`}
                label={t('arrivalCode')}
                className="size-36 shrink-0 lg:size-48"
              />
            )}
            <div>
              <h2 id="arrived" className="text-xl font-medium lg:text-2xl">
                {t('displayArrived')}
              </h2>
              <p className="mt-1 text-lg text-muted-strong">{t(codeWorks ? 'displayScan' : 'askStaff')}</p>
            </div>
          </section>
        </div>
      </div>
      <footer className="flex flex-wrap items-center gap-2 text-sm text-muted-strong">
        <p className="mr-auto tabular-nums" data-live={live}>
          {t('displayUpdated', { time: clock(q.dataUpdatedAt, lang, d.timezone) })}
        </p>
        <Button
          variant="ghost"
          aria-pressed={lang === 'hi'}
          onClick={() => {
            document.cookie = `${LANG_COOKIE}=${lang === 'hi' ? 'en' : 'hi'}; path=/; max-age=31536000; samesite=lax`;
            router.refresh();
          }}
        >
          {lang === 'hi' ? 'English' : 'हिन्दी'}
        </Button>
        {canSpeak && (
          <Button variant="ghost" aria-pressed={voice} onClick={() => setVoice(!voice)}>
            {voice ? <Volume2 aria-hidden className="size-5" /> : <VolumeX aria-hidden className="size-5" />}
            {t(voice ? 'voiceOn' : 'voiceOff')}
          </Button>
        )}
        <Button
          variant="ghost"
          onClick={() => void document.documentElement.requestFullscreen?.().catch(() => undefined)}
        >
          <Maximize aria-hidden className="size-5" /> {t('fullScreen')}
        </Button>
      </footer>
    </div>
  );
}
