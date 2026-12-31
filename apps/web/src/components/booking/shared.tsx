'use client';
import type { SharedView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { api, ApiError } from '@/lib/api';
import { useParty, useSave } from '@/lib/hooks';
import { pollEvery, useLive } from '@/lib/live';
import { PhoneCode } from '../phone-code';
import { useT } from '../providers';
import { Alert, Badge, Button, Failure, Skeleton } from '../ui';
import { isActive, TrackPanel } from './track';

/** Lets a walk-in customer take over the booking that reception made for them. The link works once. */
function Claim({ token, showDevInbox }: { token: string; showDevInbox: boolean }) {
  const { t, lang, err } = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const party = useParty();
  const save = useSave<{ bookingId: string }>((r) => router.replace(`/bookings/${r.bookingId}`));
  const claim = () => save.save(`/shared/${token}/claim`);
  if (!party.ready) return null;
  return (
    <section className="space-y-4 rounded-2xl border border-line p-5 sm:p-7">
      {party.known ? (
        <>
          <h2 className="text-xl font-medium">{t('claimTitle')}</h2>
          <Button busy={save.busy || save.saved} onClick={claim}>
            {t('claimDo')}
          </Button>
        </>
      ) : (
        <PhoneCode
          purpose="GUEST"
          heading="h2"
          title={t('claimTitle')}
          body={t('claimBody')}
          showDevInbox={showDevInbox}
          onCode={async (v) => {
            qc.setQueryData(['guest'], await api('/guest-sessions', 'POST', { ...v, language: lang }));
            claim();
          }}
        />
      )}
      {save.error && <Alert>{err(save.error)}</Alert>}
    </section>
  );
}

/** What someone with a link sees: the shop, the token and the timing. Never who it is or what it is for. */
export function SharedTurn({ showDevInbox }: { showDevInbox: boolean }) {
  const { t } = useT();
  const { token } = useParams<{ token: string }>();
  const [live, setLive] = useState(false);
  const q = useQuery({
    queryKey: ['shared', token],
    queryFn: () => api<SharedView>(`/shared/${token}`),
    refetchInterval: (query) =>
      query.state.data && isActive(query.state.data.track.status) ? pollEvery(live) : false,
  });
  const active = !!q.data && isActive(q.data.track.status);
  useLive(active ? { kind: 'shared', token } : null, () => q.refetch(), setLive);
  const status = q.error instanceof ApiError ? q.error.status : 0;
  if (status === 404 || status === 410)
    return (
      <>
        <h1 className="text-3xl font-medium tracking-tight">{t('linkEnded')}</h1>
        <p className="mt-2 text-muted-strong">{t('linkEndedBody')}</p>
      </>
    );
  const s = q.data;
  if (!s) return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton />;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-medium tracking-tight">{t('sharedTitle', { name: s.businessName })}</h1>
        <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-strong">
          {s.locality}
          {s.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
        </p>
      </div>
      <TrackPanel shared track={s.track} receivedAt={q.dataUpdatedAt} timezone={s.timezone} live={live} />
      {s.claimable && active && <Claim token={token} showDevInbox={showDevInbox} />}
    </div>
  );
}
