'use client';
import type { LocalityView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { LocateFixed, MapPin } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { locate, usePlace, type Place } from '@/lib/place';
import { useT } from './providers';
import { Alert, Button, Failure, Field, Modal, Skeleton } from './ui';

/** Reads the saved place after the first paint, so server and browser render the same page. */
export function useSavedPlace() {
  useEffect(() => void usePlace.persist.rehydrate(), []);
  return usePlace((s) => s.place);
}
const row = 'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left hover:bg-surface';

export function PlacePicker({ className }: { className?: string }) {
  const { t } = useT();
  const place = useSavedPlace();
  const { recent, choose } = usePlace();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [denied, setDenied] = useState(false);
  const areas = useQuery({
    queryKey: ['localities', q],
    queryFn: () => api<LocalityView[]>(`/localities?q=${encodeURIComponent(q)}`),
    enabled: open,
    placeholderData: (p) => p,
  });
  const pick = (p: Place | null) => {
    choose(p);
    setOpen(false);
  };
  const current = async () => {
    setBusy(true);
    setDenied(false);
    try {
      pick({ ...(await locate()), label: 'current', current: true });
    } catch {
      setDenied(true);
    } finally {
      setBusy(false);
    }
  };
  const label = !place ? t('anywhere') : place.current ? t('currentLocation') : place.label;
  return (
    <>
      <Button variant="secondary" aria-haspopup="dialog" className={className} onClick={() => setOpen(true)}>
        <MapPin aria-hidden className="size-4 shrink-0 text-brand" />
        <span className="sr-only">{t('chooseLocation')}: </span>
        <span className="truncate">{label}</span>
      </Button>
      <Modal title={t('chooseLocation')} open={open} onClose={() => setOpen(false)}>
        <Button variant="secondary" className="w-full" busy={busy} onClick={() => void current()}>
          {!busy && <LocateFixed aria-hidden className="size-4" />} {t('useCurrent')}
        </Button>
        {denied && (
          <div className="mt-3">
            <Alert>{t('locationDenied')}</Alert>
          </div>
        )}
        <div className="mt-5">
          <Field label={t('areaSearch')} value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {!q && recent.length > 0 && (
          <>
            <h3 className="mt-5 mb-1 text-sm text-muted-strong">{t('recent')}</h3>
            <ul>
              {recent.map((r) => (
                <li key={r.label}>
                  <button type="button" className={row} onClick={() => pick(r)}>
                    {r.label}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <div className="mt-4">
          {areas.isError ? (
            <Failure error={areas.error} retry={() => void areas.refetch()} />
          ) : !areas.data ? (
            <Skeleton rows={2} />
          ) : (
            <ul>
              {!q && (
                <li>
                  <button type="button" className={row} onClick={() => pick(null)}>
                    {t('anywhere')}
                  </button>
                </li>
              )}
              {areas.data.map((a) => (
                <li key={`${a.locality}|${a.city}`}>
                  <button
                    type="button"
                    className={row}
                    onClick={() => pick({ label: a.locality, lat: a.lat, lng: a.lng })}
                  >
                    <span>
                      {a.locality} <span className="text-muted-strong">{a.city}</span>
                    </span>
                  </button>
                </li>
              ))}
              {!areas.data.length && <li className="px-3 py-3 text-muted-strong">{t('noAreas')}</li>}
            </ul>
          )}
        </div>
      </Modal>
    </>
  );
}
