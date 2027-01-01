'use client';
import type { BookingView, PinView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, LockOpen, MapPin } from 'lucide-react';
import { useState } from 'react';
import { api } from '@/lib/api';
import { clock, countdown } from '@/lib/format';
import { useSave, useServerNow } from '@/lib/hooks';
import { useT } from '../providers';
import { Alert, Badge, Button, card, cn, Failure, Skeleton } from '../ui';

/** Tells the shop the customer is there. The phone's position is asked for only after the tap. */
export function Arrival({ b }: { b: BookingView }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const [failed, setFailed] = useState(false);
  const [locating, setLocating] = useState(false);
  const save = useSave<BookingView>((v) => qc.setQueryData(['booking', b.id], v));
  if (!b.actions.checkIn) return null;
  const here = () => {
    setFailed(false);
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        setLocating(false);
        save.save(`/bookings/${b.id}/check-in`, {
          lat: coords.latitude,
          lng: coords.longitude,
          accuracy: Math.min(100_000, coords.accuracy),
        });
      },
      () => {
        setLocating(false);
        setFailed(true);
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 0 },
    );
  };
  return (
    <section aria-labelledby="arrive" className={cn(card, 'p-5 sm:p-6')}>
      <h2 id="arrive" className="heading">
        {t('arriveTitle')}
      </h2>
      <p className="mt-1 text-muted-strong">{t('arriveBody')}</p>
      <Button className="mt-4" variant="secondary" busy={locating || save.busy} onClick={here}>
        <MapPin aria-hidden className="size-4" /> {t('imHere')}
      </Button>
      {(failed || save.error) && (
        <div className="mt-3">
          <Alert>{failed ? t('arriveNoPlace') : err(save.error)}</Alert>
        </div>
      )}
    </section>
  );
}

/** Read from the server each time and never kept, so it cannot be shown from a stored copy. */
export function Pin({ b }: { b: BookingView }) {
  const { t, lang, err } = useT();
  const on = b.actions.pin;
  const q = useQuery({
    queryKey: ['pin', b.id],
    queryFn: () => api<PinView>(`/bookings/${b.id}/pin`),
    enabled: on,
    gcTime: 0,
    staleTime: 0,
    refetchInterval: (query) => {
      const p = query.state.data;
      if (!p) return false;
      const until = Date.parse(p.lockedUntil ?? p.expiresAt) - Date.parse(p.now);
      return Math.min(60_000, Math.max(1000, until + 500));
    },
  });
  const qc = useQueryClient();
  const renew = useSave<PinView>((v) => qc.setQueryData(['pin', b.id], v));
  const now = useServerNow(q.data?.now, q.dataUpdatedAt);
  const collect = !!b.job;
  if (!on) {
    const soon = ['SCHEDULED', 'WAITING', 'CALLED'].includes(b.track.status);
    return b.service.pinRequired && !collect && soon ? (
      <section
        aria-labelledby="pin-locked"
        className="flex items-start gap-4 rounded-2xl border border-line bg-surface p-5 sm:p-6"
      >
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-line bg-white text-muted-strong">
          <Lock aria-hidden className="size-5" />
        </span>
        <div>
          <h2 id="pin-locked" className="font-medium">
            {t('pinLockedTitle')}
          </h2>
          <p className="mt-0.5 text-[15px] text-muted-strong">{t('pinWaiting')}</p>
        </div>
      </section>
    ) : null;
  }
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  if (!q.data) return <Skeleton rows={2} />;
  const { pin, lockedUntil, expiresAt } = q.data;
  return (
    <section aria-labelledby="pin" className="rounded-2xl border border-brand bg-brand-soft p-5 sm:p-7">
      <div className="flex flex-wrap items-center gap-3">
        <LockOpen aria-hidden className="size-5 text-brand-dark" />
        <h2 id="pin" className="heading">
          {t(collect ? 'pinCollect' : 'pinTitle')}
        </h2>
        {!lockedUntil && <Badge tone="ok">{t('pinUnlocked')}</Badge>}
      </div>
      {lockedUntil ? (
        <p role="status" className="mt-2 text-warn-ink">
          {t('pinLocked', { time: countdown(Math.max(0, Date.parse(lockedUntil) - now)) })}
        </p>
      ) : (
        <>
          <p data-testid="pin" aria-label={pin!.split('').join(' ')} className="mt-4">
            {pin!.split('').map((d, i) => (
              <span
                key={i}
                className="figures mr-1.5 inline-block w-11 rounded-xl border border-brand/30 bg-white py-2.5 text-center text-3xl font-medium last:mr-0 sm:mr-2 sm:w-14 sm:py-3 sm:text-4xl"
              >
                {d}
              </span>
            ))}
          </p>
          <p className="mt-3">{t(collect ? 'pinCollectBody' : 'pinBody')}</p>
          <p className="mt-1 text-sm text-muted-strong tabular-nums">
            {t('pinUntil', { time: clock(expiresAt, lang, b.shop.timezone) })}
          </p>
          <Button
            variant="secondary"
            className="mt-4"
            busy={renew.busy}
            onClick={() => renew.save(`/bookings/${b.id}/pin/reissue`)}
          >
            {t('pinNew')}
          </Button>
        </>
      )}
      {renew.error && (
        <div className="mt-3">
          <Alert>{err(renew.error)}</Alert>
        </div>
      )}
    </section>
  );
}
