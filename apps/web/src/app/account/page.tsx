import { showDevInbox } from '@/lib/dev-inbox';
import { AccountPage } from './view';

export default function Page() {
  return <AccountPage showDevInbox={showDevInbox()} />;
}
