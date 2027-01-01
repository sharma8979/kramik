import { Suspense } from 'react';
import { Skeleton } from '@/components/ui';
import { showDevInbox } from '@/lib/dev-inbox';
import { NewCase } from './form';

export const metadata = { title: 'Support' };
export default function NewCasePage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6 md:py-14">
      <Suspense fallback={<Skeleton rows={4} />}>
        <NewCase showDevInbox={showDevInbox()} />
      </Suspense>
    </div>
  );
}
