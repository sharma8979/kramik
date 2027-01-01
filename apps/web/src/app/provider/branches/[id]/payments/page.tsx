'use client';
import { BranchFrame } from '@/components/provider/branch-frame';
import { Payments } from '@/components/provider/payments';

export default function PaymentsPage() {
  return <BranchFrame>{(b) => <Payments branchId={b.id} />}</BranchFrame>;
}
