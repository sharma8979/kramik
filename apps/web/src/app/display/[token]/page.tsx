import { Display } from './view';

// The address is a secret between the shop and its screen.
export const metadata = {
  title: 'Now serving',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};
export default function Page() {
  return <Display />;
}
