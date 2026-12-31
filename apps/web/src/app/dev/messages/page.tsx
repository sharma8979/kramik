import { notFound } from 'next/navigation';
import { showDevInbox } from '@/lib/dev-inbox';
import { DevMessages } from './view';

export const metadata = { title: 'Simulated messages', robots: { index: false, follow: false } };
/** Does not exist outside development and test. */
export default function Page() {
  if (!showDevInbox()) notFound();
  return <DevMessages />;
}
