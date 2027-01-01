import type { Metadata } from 'next';
import { Pay } from './view';

export const metadata: Metadata = { title: 'Payment', robots: { index: false } };
export default async function PayPage({ params }: { params: Promise<{ orderId: string }> }) {
  return (
    <div className="mx-auto max-w-lg px-4 py-10 sm:px-6 md:py-14">
      <Pay id={(await params).orderId} />
    </div>
  );
}
