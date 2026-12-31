import { showDevInbox } from '@/lib/dev-inbox';
import { CheckInPage } from './view';

export const metadata = { title: 'Check in', robots: { index: false, follow: false } };
export default function Page() {
  return <CheckInPage showDevInbox={showDevInbox()} />;
}
