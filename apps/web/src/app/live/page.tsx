import type { Metadata } from 'next';
import { Live } from './view';

export const metadata: Metadata = { title: 'Live queue' };
export default function LivePage() {
  return <Live />;
}
