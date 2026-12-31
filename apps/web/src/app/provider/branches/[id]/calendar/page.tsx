'use client';
import { BranchFrame } from '@/components/provider/branch-frame';
import { Calendar } from '@/components/provider/calendar';

export default function CalendarPage() {
  return <BranchFrame>{(b) => <Calendar branchId={b.id} />}</BranchFrame>;
}
