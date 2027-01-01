'use client';
import { PartyGate } from '@/components/booking/party-gate';
import { Inbox, MessageSettings } from '@/components/notices';
import { useT } from '@/components/providers';

export function MessagesPage({ showDevInbox }: { showDevInbox: boolean }) {
  const { t } = useT();
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6 md:py-12">
      <h1 className="mb-6 title">{t('messages')}</h1>
      <PartyGate next="/notifications" showDevInbox={showDevInbox}>
        <div className="space-y-6">
          <Inbox />
          <MessageSettings showDevInbox={showDevInbox} />
        </div>
      </PartyGate>
    </div>
  );
}
