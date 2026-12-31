'use client';
import { PartyGate } from '@/components/booking/party-gate';
import { Inbox, MessageSettings } from '@/components/notices';
import { useT } from '@/components/providers';

export function MessagesPage({ showDevInbox }: { showDevInbox: boolean }) {
  const { t } = useT();
  return (
    <div className="mx-auto max-w-2xl px-4 py-8 sm:px-6 md:py-12">
      <h1 className="mb-6 text-3xl font-medium tracking-tight">{t('messages')}</h1>
      <PartyGate next="/notifications" showDevInbox={showDevInbox}>
        <div className="space-y-12">
          <Inbox />
          <MessageSettings showDevInbox={showDevInbox} />
        </div>
      </PartyGate>
    </div>
  );
}
