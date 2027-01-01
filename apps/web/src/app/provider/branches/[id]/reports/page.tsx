'use client';
import { BranchFrame } from '@/components/provider/branch-frame';
import { Reports } from '@/components/provider/reports';

export default function ReportsPage() {
  return <BranchFrame>{(b) => <Reports branchId={b.id} />}</BranchFrame>;
}
