'use client';
import type { DisplayView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { Maximize, Volume2, VolumeX } from 'lucide-react';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { LogoMark } from '@/components/logo';
import { useT } from '@/components/providers';
import { Qr } from '@/components/qr';
import { Badge, Button, cn, LiveDot, Skeleton } from '@/components/ui';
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

const box = 'rounded-3xl border border-white/15 bg-white/5 p-5 lg:p-7';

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
      <div className="night flex min-h-dvh items-center justify-center px-6 py-24 text-center">
        <div className="max-w-xl">
          <h1 className="title">{t('displayOff')}</h1>
          <p className="mt-2 text-lg text-night-text">{t('displayOffBody')}</p>
        </div>
      </div>
    );
  if (!d)
    return (
      <div className="night min-h-dvh p-8">
        {q.isError ? <p className="text-xl text-amber-300">{t('displayWaiting')}</p> : <Skeleton rows={5} />}
      </div>
    );
  const lost = !online || q.isError;
  const codeWorks = !lost && Date.parse(d.checkIn.expiresAt) > now;
  const canSpeak = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const stuck = lost || d.stale || !['OPEN', 'BUSY'].includes(d.availability);
  const label = 'text-lg font-medium text-night-text lg:text-2xl';
  const one = d.serving.length === 1;
  return (
    <div className="night flex min-h-dvh flex-col gap-6 p-5 sm:p-8 lg:gap-8 lg:p-12">
      <header className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 border-b border-white/15 pb-5 lg:pb-7">
        <div className="flex min-w-0 items-center gap-4">
          <LogoMark className="size-10 shrink-0 lg:size-14" />
          <div className="min-w-0">
            <h1 className="font-display text-2xl font-light tracking-tight break-words lg:text-4xl">
              {d.businessName}
            </h1>
            <p className="flex flex-wrap items-center gap-3 text-base text-night-text lg:text-xl">
              {d.branchName}
              {d.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-5">
          <p className="figures rounded-xl border border-white/15 px-4 py-2 text-2xl lg:text-4xl">
            {clock(now, lang, d.timezone)}
          </p>
          {live && !stuck && (
            <p className="flex items-center gap-2 text-base text-emerald-300 lg:text-xl">
              <LiveDot /> {t('liveOn')}
            </p>
          )}
        </div>
      </header>
      {stuck && (
        <p
          role="status"
          className="rounded-xl border border-amber-300/40 bg-amber-300/10 px-5 py-4 text-xl text-amber-200 lg:text-2xl"
        >
          {lost
            ? t('displayLost', { time: clock(d.now, lang, d.timezone) })
            : d.stale
              ? t('displayStale')
              : t(`avail_${d.availability}`)}
        </p>
      )}
      <div className="grid flex-1 content-center gap-6 lg:grid-cols-[1.25fr_1fr] lg:gap-8">
        <section aria-labelledby="serving" aria-live="polite" className="flex flex-col">
          <h2 id="serving" className={cn(label, 'mb-4')}>
            {t('nowServing')}
          </h2>
          {d.serving.length ? (
            <ul className={cn('grid flex-1 gap-4 lg:gap-6', !one && 'sm:grid-cols-2')}>
              {d.serving.map((s) => (
                <li
                  key={s.token}
                  className={cn(
                    'flex min-w-0 flex-col items-center justify-center rounded-3xl border border-white/15 bg-white/5 p-5 text-center lg:p-8',
                    s.state === 'CALLED' && 'border-blue-400 bg-blue-500/20',
                  )}
                >
                  <p
                    className={cn(
                      'figures leading-none font-medium',
                      one ? 'text-8xl lg:text-[11rem]' : 'text-7xl lg:text-9xl',
                    )}
                  >
                    <span className="sr-only">{t('tokenLabel')} </span>
                    {s.token}
                  </p>
                  <p className="mt-4 text-xl break-words text-blue-300 lg:text-3xl">{s.station}</p>
                  <p
                    className={cn(
                      'mt-1 text-lg lg:text-2xl',
                      s.state === 'CALLED' ? 'font-medium' : 'text-night-text',
                    )}
                  >
                    {t(s.state === 'CALLED' ? 'pleaseCome' : 'beingServed')}
                  </p>
                </li>
              ))}
            </ul>
          ) : (
            <p className="flex flex-1 items-center justify-center rounded-3xl border border-white/15 p-8 text-center text-xl text-night-text lg:text-2xl">
              {t('nobodyServed')}
            </p>
          )}
        </section>
        <div className="flex flex-col gap-4 lg:gap-6">
          <section aria-labelledby="next" className={box}>
            <h2 id="next" className={label}>
              {t('nextUp')}
            </h2>
            {d.next.length ? (
              <ol className="figures mt-3 flex flex-wrap gap-x-8 gap-y-2 text-5xl font-medium text-amber-300 lg:text-7xl">
                {d.next.map((n) => (
                  <li key={n.token}>{n.token}</li>
                ))}
              </ol>
            ) : (
              <p className="mt-3 text-xl">{t(d.stale ? 'askStaff' : 'nobodyNext')}</p>
            )}
          </section>
          {d.upcoming.length > 0 && (
            <div className={box}>
              <p className={label}>{t('afterThat')}</p>
              <ul className="figures mt-3 flex flex-wrap gap-3 text-2xl lg:text-4xl">
                {d.upcoming.map((n) => (
                  <li key={n} className="rounded-xl border border-white/15 bg-white/10 px-4 py-2">
                    {n}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <section aria-labelledby="arrived" className={cn(box, 'flex items-center gap-5')}>
            {codeWorks && (
              <Qr
                value={`${window.location.origin}${d.checkIn.path}`}
                label={t('arrivalCode')}
                className="size-32 shrink-0 rounded-xl lg:size-44"
              />
            )}
            <div className="min-w-0">
              <h2 id="arrived" className="text-xl font-medium lg:text-2xl">
                {t('displayArrived')}
              </h2>
              <p className="mt-1 text-lg text-night-text">{t(codeWorks ? 'displayScan' : 'askStaff')}</p>
            </div>
          </section>
        </div>
      </div>
      <footer className="flex flex-wrap items-center gap-2 border-t border-white/15 pt-4 text-sm text-night-text">
        <p className="figures mr-auto" data-live={live}>
          {t('displayUpdated', { time: clock(q.dataUpdatedAt, lang, d.timezone) })}
        </p>
        <Button
          variant="night"
          aria-pressed={lang === 'hi'}
          onClick={() => {
            document.cookie = `${LANG_COOKIE}=${lang === 'hi' ? 'en' : 'hi'}; path=/; max-age=31536000; samesite=lax`;
            router.refresh();
          }}
        >
          {lang === 'hi' ? 'English' : 'हिन्दी'}
        </Button>
        {canSpeak && (
          <Button variant="night" aria-pressed={voice} onClick={() => setVoice(!voice)}>
            {voice ? <Volume2 aria-hidden className="size-5" /> : <VolumeX aria-hidden className="size-5" />}
            {t(voice ? 'voiceOn' : 'voiceOff')}
          </Button>
        )}
        <Button
          variant="night"
          onClick={() => void document.documentElement.requestFullscreen?.().catch(() => undefined)}
        >
          <Maximize aria-hidden className="size-5" /> {t('fullScreen')}
        </Button>
      </footer>
    </div>
  );
}
