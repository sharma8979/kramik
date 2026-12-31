import { Suspense } from 'react';
import { BookingList } from '@/components/booking/list';
import { Skeleton } from '@/components/ui';
import { showDevInbox } from '@/lib/dev-inbox';

export const metadata = { title: 'Bookings' };
export default function BookingsPage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 md:py-12">
      <Suspense fallback={<Skeleton />}>
        <BookingList showDevInbox={showDevInbox()} />
      </Suspense>
    </div>
  );
}
