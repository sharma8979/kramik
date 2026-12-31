import { Suspense } from 'react';
import { BookingWizard } from '@/components/booking/wizard';
import { Skeleton } from '@/components/ui';
import { showDevInbox } from '@/lib/dev-inbox';

export const metadata = { title: 'Book' };
export default function BookPage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 md:py-12">
      <Suspense fallback={<Skeleton rows={5} />}>
        <BookingWizard showDevInbox={showDevInbox()} />
      </Suspense>
    </div>
  );
}
