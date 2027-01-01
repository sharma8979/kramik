'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { PhoneCode } from '@/components/phone-code';
import { useT } from '@/components/providers';
import { card, cn } from '@/components/ui';
import { api } from '@/lib/api';

export function AuthForm({ next, showDevInbox }: { next: string; showDevInbox: boolean }) {
  const { t, lang } = useT();
  const router = useRouter();
  const qc = useQueryClient();
  return (
    <div className="mx-auto max-w-lg px-4 py-10 sm:py-16">
      <div className={cn(card, 'p-5 sm:p-8')}>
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
        <p className="mt-6 border-t border-line pt-4">
          <Link
            href="/auth/recover"
            className="inline-flex min-h-11 items-center text-[15px] text-muted-strong underline underline-offset-4 hover:text-ink"
          >
            {t('recoverLink')}
          </Link>
        </p>
      </div>
    </div>
  );
}
