'use client';
import type { ProviderBranchView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { useT } from '@/components/providers';
import { Badge, Failure, SignInPrompt, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { useMe } from '@/lib/hooks';

export default function ProviderPage() {
  const { t } = useT();
  const me = useMe();
  const q = useQuery({
    queryKey: ['provider-branches'],
    queryFn: () => api<ProviderBranchView[]>('/provider/branches'),
    enabled: !!me.data,
  });
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 md:py-14">
      <h1 className="mb-8 text-3xl font-medium tracking-tight">{t('branches')}</h1>
      {me.isError ? (
        <Failure error={me.error} retry={() => void me.refetch()} />
      ) : me.data === null ? (
        <SignInPrompt next="/provider" />
      ) : q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton />
      ) : !q.data.length ? (
        <p className="text-muted-strong">{t('noBranches')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {q.data.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-3 py-5">
              <div className="mr-auto">
                <h2 className="text-lg font-medium">{b.businessName}</h2>
                <p className="text-muted-strong">
                  {b.name}, {b.locality}, {b.city}
                </p>
              </div>
              <Badge tone={b.verificationStatus === 'VERIFIED' ? 'ok' : 'warn'}>
                {t(b.verificationStatus === 'VERIFIED' ? 'verified' : 'notVerified')}
              </Badge>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
