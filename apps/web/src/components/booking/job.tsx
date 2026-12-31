'use client';
import type { BookingView } from '@kramik/shared';
import { useQueryClient } from '@tanstack/react-query';
import { dayAndTime, money } from '@/lib/format';
import { useSave } from '@/lib/hooks';
import { useT } from '../providers';
import { Alert, Badge, Button } from '../ui';

/** Drop-off work: where it stands, when to come back, and any price that needs an answer. */
export function JobPanel({ b, now }: { b: BookingView; now: number }) {
  const { t, lang, err } = useT();
  const qc = useQueryClient();
  const save = useSave<BookingView>((v) => qc.setQueryData(['booking', b.id], v));
  const { job, track, shop } = b;
  if (!job) return null;
  const at = (iso: string) => dayAndTime(iso, lang, shop.timezone, now, t);
  const { quote } = job;
  const answer = (approve: boolean) =>
    save.save(`/bookings/${b.id}/quotes/${quote!.id}`, { approve, amountMinor: quote!.amountMinor });
  const ended = track.status === 'CANCELLED';
  const open = !['READY', 'COLLECTED', 'CLOSED'].includes(job.stage ?? '');
  return (
    <section aria-labelledby="job" className="rounded-2xl border border-line p-5 sm:p-7">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm text-muted-strong">{t('jobNumber')}</p>
          <p className="text-5xl font-medium tracking-tight tabular-nums">{track.token}</p>
        </div>
        <Badge tone={job.stage === 'READY' ? 'ok' : job.stage === 'DELAYED' ? 'warn' : 'brand'}>
          {ended ? t('st_CANCELLED') : t(`stage_${job.stage ?? 'NONE'}`)}
        </Badge>
      </div>
      <h2 id="job" role="status" className="mt-6 text-2xl font-medium tracking-tight sm:text-3xl">
        {ended ? t('endedCANCELLED') : t(`stage_${job.stage ?? 'NONE'}`)}
      </h2>
      {!job.stage && !ended && (
        <p className="mt-1 text-lg">
          {t('jobNotYet')} {track.scheduledStart && at(track.scheduledStart)}
        </p>
      )}
      {quote && (
        <div className="mt-5 rounded-xl bg-brand-soft p-4">
          <p className="text-lg font-medium">{t('quoteAsk', { price: money(quote.amountMinor) })}</p>
          <p className="mt-1">{quote.description}</p>
          <p className="mt-2 text-sm text-muted-strong">{t('quoteNote')}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Button busy={save.busy} onClick={() => answer(true)}>
              {t('quoteYes', { price: money(quote.amountMinor) })}
            </Button>
            <Button variant="secondary" disabled={save.busy} onClick={() => answer(false)}>
              {t('quoteNo')}
            </Button>
          </div>
        </div>
      )}
      {save.error && (
        <div className="mt-3">
          <Alert>{err(save.error)}</Alert>
        </div>
      )}
      {job.stage && (
        <dl className="mt-6 grid gap-5 border-t border-line pt-5 sm:grid-cols-2">
          {job.estimatedPickup && open && (
            <div>
              <dt className="text-sm text-muted-strong">{t('readyAround')}</dt>
              <dd className="text-xl font-medium tabular-nums">{at(job.estimatedPickup)}</dd>
            </div>
          )}
          <div>
            <dt className="text-sm text-muted-strong">{t('agreedPrice')}</dt>
            <dd className="text-xl font-medium tabular-nums">
              {job.agreedMinor === null ? t('priceOpenJob') : money(job.agreedMinor)}
            </dd>
          </div>
        </dl>
      )}
      {job.timeline.length > 0 && (
        <ol className="mt-6 space-y-3 border-t border-line pt-5">
          {[...job.timeline].reverse().map((e) => (
            <li key={e.at} className="flex flex-wrap justify-between gap-x-6">
              <span className="min-w-0">
                {t(`stage_${e.stage}`)}
                {e.note && <span className="block text-sm text-muted-strong">{e.note}</span>}
              </span>
              <time dateTime={e.at} className="text-muted-strong tabular-nums">
                {at(e.at)}
              </time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
