import { SharedTurn } from '@/components/booking/shared';
import { showDevInbox } from '@/lib/dev-inbox';

export const metadata = { title: 'Queue', robots: { index: false, follow: false } };
export default function SharedPage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 md:py-12">
      <SharedTurn showDevInbox={showDevInbox()} />
    </div>
  );
}
