'use client';
import type { BookingView } from '@kramik/shared';

/**
 * The last known state of a few open bookings, for the page shown without a connection. It holds what is printed on a
 * token slip and nothing else: no PIN, no name, no phone number, no service, no link that opens anything.
 */
export interface Snapshot {
  id: string;
  shop: string;
  place: string;
  reference: string;
  token: number;
  status: BookingView['track']['status'];
  timezone: string;
  /** The booked time, or the start of the last estimate for a live place. */
  start: string | null;
  fixed: boolean;
  savedAt: string;
}
const KEY = 'kramik-last-known';
const MOST = 5;
const MAX_AGE = 24 * 3_600_000;

export function snapshots(): Snapshot[] {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Snapshot[];
    return all.filter((s) => Date.now() - Date.parse(s.savedAt) < MAX_AGE);
  } catch {
    return [];
  }
}
const store = (all: Snapshot[]) => {
  try {
    if (all.length) localStorage.setItem(KEY, JSON.stringify(all.slice(0, MOST)));
    else localStorage.removeItem(KEY);
  } catch {
    // A private window may refuse. Then there is simply nothing to show offline.
  }
};
export const keepSnapshot = (s: Snapshot) => store([s, ...snapshots().filter((x) => x.id !== s.id)]);
export const dropSnapshot = (id: string) => store(snapshots().filter((s) => s.id !== id));
/** On signing out, or when the session has ended: what is left on the phone must not outlive it. */
export const dropSnapshots = () => store([]);
