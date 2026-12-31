'use client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { PhoneCode } from '@/components/phone-code';
import { useT } from '@/components/providers';
import { api } from '@/lib/api';

export function AuthForm({ next, showDevInbox }: { next: string; showDevInbox: boolean }) {
  const { t, lang } = useT();
  const router = useRouter();
  const qc = useQueryClient();
  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-20">
      <PhoneCode
        purpose="LOGIN"
        title={t('authTitle')}
        body={t('authBody')}
        showDevInbox={showDevInbox}
        onCode={async (v) => {
          await api('/auth/otp/verify', 'POST', v);
          // The language chosen on this device wins; the account remembers it for the next one.
          await api('/me', 'PATCH', { language: lang }).catch(() => undefined);
          await qc.invalidateQueries({ queryKey: ['me'] });
          router.replace(next);
        }}
      />
    </div>
  );
}
