'use client';
import type { LocalityView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { LocateFixed, Map as MapIcon, MapPin } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { locate, usePlace, type Place } from '@/lib/place';
import { useT } from './providers';
import { SketchMap, type Position } from './sketch-map';
import { Alert, Button, Failure, Field, Modal, Skeleton } from './ui';

/** Reads the saved place after the first paint, so server and browser render the same page. */
export function useSavedPlace() {
  useEffect(() => void usePlace.persist.rehydrate(), []);
  return usePlace((s) => s.place);
}
/** Names of the areas with a shop, to find one's way on the map. */
export function useAreas(enabled = true) {
  const q = useQuery({
    queryKey: ['localities', ''],
    queryFn: () => api<LocalityView[]>('/localities?q='),
    enabled,
    staleTime: 600_000,
  });
  return q.data?.map((a) => ({ name: a.locality, lat: a.lat, lng: a.lng })) ?? [];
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
  /** Undefined while the list is shown; null until a point is chosen on the map. */
  const [spot, setSpot] = useState<Position | null>();
  const all = useAreas(open);
  const areas = useQuery({
    queryKey: ['localities', q],
    queryFn: () => api<LocalityView[]>(`/localities?q=${encodeURIComponent(q)}`),
    enabled: open,
    placeholderData: (p) => p,
  });
  const pick = (p: Place | null) => {
    choose(p);
    setSpot(undefined);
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
  const label = !place
    ? t('anywhere')
    : place.pinned
      ? t('mapChosen')
      : place.current
        ? t('currentLocation')
        : place.label;
  return (
    <>
      <Button variant="secondary" aria-haspopup="dialog" className={className} onClick={() => setOpen(true)}>
        <MapPin aria-hidden className="size-4 shrink-0 text-brand" />
        <span className="sr-only">{t('chooseLocation')}: </span>
        <span className="truncate">{label}</span>
      </Button>
      <Modal title={t('chooseLocation')} open={open} onClose={() => setOpen(false)}>
        {spot !== undefined ? (
          <div className="space-y-4">
            <SketchMap
              label={t('mapChoose')}
              points={[]}
              here={place}
              areas={all}
              picked={spot}
              onPick={setSpot}
            />
            <div className="flex flex-wrap gap-3">
              <Button disabled={!spot} onClick={() => spot && pick({ ...spot, label: 'map', pinned: true })}>
                {t('mapUse')}
              </Button>
              <Button variant="secondary" onClick={() => setSpot(undefined)}>
                {t('back')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <Button variant="secondary" className="w-full" busy={busy} onClick={() => void current()}>
              {!busy && <LocateFixed aria-hidden className="size-4" />} {t('useCurrent')}
            </Button>
            <Button
              variant="secondary"
              className="mt-3 w-full"
              disabled={!all.length}
              onClick={() => setSpot(null)}
            >
              <MapIcon aria-hidden className="size-4" /> {t('mapChoose')}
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
          </>
        )}
      </Modal>
    </>
  );
}
