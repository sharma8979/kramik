'use client';
import { useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { useParty } from '@/lib/hooks';
import { PhoneCode } from '../phone-code';
import { useT } from '../providers';
import { Failure, SignInPrompt, Skeleton } from '../ui';

/** For pages that an account or a confirmed phone number can use. Asks for one of the two first. */
export function PartyGate({
  next,
  showDevInbox,
  children,
}: {
  next: string;
  showDevInbox: boolean;
  children: ReactNode;
}) {
  const { t, lang } = useT();
  const qc = useQueryClient();
  const party = useParty();
  if (party.error) return <Failure error={party.error} retry={party.refetch} />;
  if (!party.ready) return <Skeleton rows={4} />;
  if (party.known) return children;
  return (
    <div className="space-y-10">
      <SignInPrompt next={next} />
      <div className="rounded-xl border border-line p-6">
        <PhoneCode
          purpose="GUEST"
          heading="h2"
          title={t('confirmPhone')}
          body={t('confirmPhoneBody')}
          showDevInbox={showDevInbox}
          onCode={async (v) => {
            qc.setQueryData(['guest'], await api('/guest-sessions', 'POST', { ...v, language: lang }));
          }}
        />
      </div>
    </div>
  );
}
