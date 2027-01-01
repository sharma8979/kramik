'use client';
import Link from 'next/link';
import { CaseList } from '@/components/case';
import { useT } from '@/components/providers';
import { buttonClass, Section, Skeleton } from '@/components/ui';
import { useParty } from '@/lib/hooks';

const FAQ = ['help1', 'help2', 'help3', 'help4', 'help5'] as const;
export default function SupportPage() {
  const { t } = useT();
  const party = useParty();
  return (
    <div className="mx-auto max-w-2xl space-y-10 px-4 py-10 sm:px-6 md:py-14">
      <header className="space-y-4">
        <h1 className="text-3xl font-medium tracking-tight">{t('support')}</h1>
        <p className="text-lg text-muted-strong">{t('supportBody')}</p>
        <Link href="/support/new" className={buttonClass()}>
          {t('supportWrite')}
        </Link>
      </header>
      <Section id="cases" title={t('supportCases')}>
        {!party.ready ? (
          <Skeleton rows={1} />
        ) : party.known ? (
          <CaseList
            path="/complaints"
            queryKey={['cases']}
            href={(id) => `/support/${id}`}
            side="customer"
            empty={<p className="text-muted-strong">{t('supportNone')}</p>}
          />
        ) : (
          <p className="text-muted-strong">{t('supportSignIn')}</p>
        )}
      </Section>
      <Section id="help" title={t('faq')}>
        <div className="divide-y divide-line border-y border-line">
          {FAQ.map((k) => (
            <details key={k} className="group py-1">
              <summary className="flex min-h-12 cursor-pointer items-center font-medium">{t(k)}</summary>
              <p className="pb-4 text-muted-strong">{t(`${k}b`)}</p>
            </details>
          ))}
        </div>
      </Section>
      <p className="rounded-lg bg-warn-soft px-4 py-3 text-warn-ink">{t('supportEmergency')}</p>
    </div>
  );
}
