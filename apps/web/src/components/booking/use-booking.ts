'use client';
import type { BookingView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useServerNow } from '@/lib/hooks';
import { pollEvery, useLive } from '@/lib/live';
import { dropSnapshot, keepSnapshot } from '@/lib/snapshot';
import { isActive } from './track';

/** One booking, kept current. Anything that depends on time uses the server's clock. */
export function useBooking(id: string) {
  const [live, setLive] = useState(false);
  const q = useQuery({
    queryKey: ['booking', id],
    queryFn: () => api<BookingView>(`/bookings/${id}`),
    refetchInterval: (query) => {
      const b = query.state.data;
      return b && isActive(b.track.status) ? pollEvery(live) : false;
    },
  });
  const active = !!q.data && isActive(q.data.track.status);
  useLive(active ? { kind: 'booking', id } : null, () => q.refetch(), setLive);
  // For the page shown without a connection. A finished booking has nothing left to follow.
  const b = q.data;
  useEffect(() => {
    if (!b) return;
    if (!isActive(b.track.status)) return dropSnapshot(b.id);
    keepSnapshot({
      id: b.id,
      shop: b.shop.businessName,
      place: `${b.shop.addressLine}, ${b.shop.locality}`,
      reference: b.reference,
      token: b.track.token,
      status: b.track.status,
      timezone: b.shop.timezone,
      start: b.track.scheduledStart ?? b.track.eta?.start ?? null,
      fixed: !!b.track.scheduledStart,
      savedAt: b.track.now,
    });
  }, [b]);
  const now = useServerNow(q.data?.track.now, q.dataUpdatedAt);
  return { q, live, now, active };
}
