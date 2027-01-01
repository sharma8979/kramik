'use client';
import { useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { PhoneCode } from '@/components/phone-code';
import { useT } from '@/components/providers';
import { card, cn, Field } from '@/components/ui';
import { api } from '@/lib/api';

/** For someone who no longer has the number of their account but wrote down a recovery code. */
export function RecoverForm({ showDevInbox }: { showDevInbox: boolean }) {
  const { t } = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const [recoveryCode, setRecoveryCode] = useState('');
  return (
    <div className="mx-auto max-w-lg px-4 py-10 sm:py-16">
      <div className={cn(card, 'space-y-6 p-5 sm:p-8')}>
        <header>
          <h1 className="title">{t('recoverTitle')}</h1>
          <p className="mt-2 text-muted-strong">{t('recoverBody')}</p>
        </header>
        <Field
          label={t('recoveryCode')}
          hint={t('recoveryCodeHint')}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={60}
          className="figures uppercase"
          value={recoveryCode}
          onChange={(e) => setRecoveryCode(e.target.value)}
        />
        <PhoneCode
          purpose="RECOVER"
          body={t('recoverNumber')}
          showDevInbox={showDevInbox}
          onCode={async (v) => {
            await api('/auth/recover', 'POST', { ...v, recoveryCode });
            await qc.invalidateQueries({ queryKey: ['me'] });
            router.replace('/account');
          }}
        />
        <p className="border-t border-line pt-5 text-sm text-muted-strong">
          {t('recoverNone')}{' '}
          <Link href="/support" className="text-ink underline underline-offset-4">
            {t('support')}
          </Link>
        </p>
      </div>
    </div>
  );
}
