'use client';
import { BranchFrame } from '@/components/provider/branch-frame';
import { Jobs } from '@/components/provider/jobs';

export default function JobsPage() {
  return <BranchFrame>{(b) => <Jobs branchId={b.id} />}</BranchFrame>;
}
