import { showDevInbox } from '@/lib/dev-inbox';
import { MessagesPage } from './view';

export const metadata = { title: 'Messages' };
export default function Page() {
  return <MessagesPage showDevInbox={showDevInbox()} />;
}
