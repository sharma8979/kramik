import { showDevInbox } from '@/lib/dev-inbox';
import { RecoverForm } from './form';

export const metadata = { title: 'Move your account to a new number' };
export default function RecoverPage() {
  return <RecoverForm showDevInbox={showDevInbox()} />;
}
