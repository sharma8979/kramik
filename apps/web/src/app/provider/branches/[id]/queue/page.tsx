'use client';
import { Suspense } from 'react';
import { BranchFrame } from '@/components/provider/branch-frame';
import { Queue } from '@/components/provider/queue';
import { Skeleton } from '@/components/ui';

export default function QueuePage() {
  return (
    <BranchFrame bare>
      {(b) => (
        <Suspense fallback={<Skeleton rows={5} />}>
          <Queue branchId={b.id} />
        </Suspense>
      )}
    </BranchFrame>
  );
}
