'use client';
import type { BookingView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { useServerNow } from '@/lib/hooks';
import { pollEvery, useLive } from '@/lib/live';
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
  const now = useServerNow(q.data?.track.now, q.dataUpdatedAt);
  return { q, live, now, active };
}
