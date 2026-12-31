'use client';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface Place {
  label: string;
  lat: number;
  lng: number;
  /** True for the device's own position, whose label is translated when shown. */
  current?: boolean;
}
interface PlaceState {
  place: Place | null;
  recent: Place[];
  choose: (p: Place | null) => void;
}
/** About 100 m: enough to sort by distance without keeping an exact position. */
const coarse = (n: number) => Math.round(n * 1000) / 1000;

/** A UI preference on this device. It is sent only with a search and never stored in the account. */
export const usePlace = create<PlaceState>()(
  persist(
    (set) => ({
      place: null,
      recent: [],
      choose: (p) =>
        set((s) => {
          const place = p && { ...p, lat: coarse(p.lat), lng: coarse(p.lng) };
          const recent =
            place && !place.current
              ? [place, ...s.recent.filter((r) => r.label !== place.label)].slice(0, 5)
              : s.recent;
          return { place, recent };
        }),
    }),
    { name: 'kramik-place', version: 1, skipHydration: true },
  ),
);
export const locate = () =>
  new Promise<{ lat: number; lng: number }>((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject(new Error('unsupported'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }),
      reject,
      { timeout: 10_000, maximumAge: 300_000 },
    );
  });
