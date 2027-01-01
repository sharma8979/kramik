'use client';
import { BranchFrame } from '@/components/provider/branch-frame';
import { ShopReviewList } from '@/components/provider/reviews';

export default function ShopReviewsPage() {
  return <BranchFrame>{(b) => <ShopReviewList businessId={b.businessId} />}</BranchFrame>;
}
