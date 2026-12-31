'use client';
import { useQuery } from '@tanstack/react-query';
import { useT } from '@/components/providers';
import { Badge, Failure, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { clock } from '@/lib/format';

interface DevMessage {
  channel: 'PUSH' | 'SMS';
  to: string;
  title: string;
  body: string;
  at: string;
}
export function DevMessages() {
  const { t, lang } = useT();
  const q = useQuery({
    queryKey: ['dev-messages'],
    queryFn: () => api<DevMessage[]>('/dev/messages'),
    refetchInterval: 3000,
  });
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 md:py-12">
      <h1 className="text-3xl font-medium tracking-tight">{t('devMessages')}</h1>
      <p className="mt-2 mb-6 text-warn-ink">{t('devMessagesBody')}</p>
      {q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton />
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {q.data.map((m) => (
            <li key={`${m.at}${m.title}`} className="py-4">
              <p className="flex flex-wrap items-center gap-2 text-sm text-muted-strong tabular-nums">
                <Badge>{m.channel}</Badge> {m.to} · {clock(m.at, lang, 'Asia/Kolkata')}
              </p>
              <p className="mt-1 font-medium">{m.title}</p>
              <p>{m.body}</p>
            </li>
          ))}
          {!q.data.length && <li className="py-6">{t('noMessages')}</li>}
        </ul>
      )}
    </div>
  );
}
