'use client';
import type { AdminCase } from '@kramik/shared';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Load } from '@/components/admin/common';
import { CaseStatus, CaseThread } from '@/components/case';
import { FormError, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Badge, Button, buttonClass, Check, Choice, Field, Section, TextArea } from '@/components/ui';
import { dateTime, money, paise } from '@/lib/format';
import { useMe, useSave } from '@/lib/hooks';
import type { Key } from '@/lib/i18n';

type Step = 'REPLY' | 'ASK_SHOP' | 'NOTE' | 'RESOLVE' | 'CLOSE' | 'REFUND';
function Act({ c }: { c: AdminCase }) {
  const { t } = useT();
  const qc = useQueryClient();
  const may = new Set(useMe().data?.memberships.flatMap((m) => m.permissions));
  const support = may.has('platform.support');
  const [step, setStep] = useState<Step | null>(null);
  const store = (next: AdminCase) => {
    qc.setQueryData(['admin-case', c.id], next);
    void qc.invalidateQueries({ queryKey: ['admin-cases'] });
  };
  // On its own, so that taking the case never closes a form someone has begun to fill in.
  const take = useSave<AdminCase>(store);
  const act = useSave<AdminCase>((next) => {
    store(next);
    setStep(null);
  });
  const path = `/admin/cases/${c.id}/actions`;
  const over = c.status === 'CLOSED';
  const working = !over && c.status !== 'RESOLVED';
  const mine = !!c.assignee?.me && c.status !== 'APPEALED';
  const steps: Step[] = [
    ...(support && mine && working
      ? (['REPLY', ...(c.businessName ? ['ASK_SHOP'] : []), 'RESOLVE'] as Step[])
      : []),
    ...(c.canRefund && working && c.assignee ? (['REFUND'] as Step[]) : []),
    ...(over ? [] : (['NOTE'] as Step[])),
    ...(support && !over && (mine || c.status === 'RESOLVED') ? (['CLOSE'] as Step[]) : []),
  ];
  return (
    <Section id="act" title={t('caseNext')}>
      <div className="space-y-6">
        {support && working && !mine && (
          <Button busy={take.busy} onClick={() => take.save(path, { action: 'TAKE' })}>
            {t(c.assignee && c.status !== 'APPEALED' ? 'caseTakeOver' : 'caseTake')}
          </Button>
        )}
        {steps.length > 0 && (
          <div role="radiogroup" aria-label={t('caseNext')} className="grid gap-2 sm:grid-cols-2">
            {steps.map((s) => (
              <Choice key={s} name="step" checked={step === s} onChange={() => setStep(s)}>
                <span>
                  {t(`caseDo_${s}`)}
                  <span className="block text-sm text-muted-strong">{t(`caseDoNote_${s}`)}</span>
                </span>
              </Choice>
            ))}
          </div>
        )}
        {step && (
          <form
            key={step}
            className="max-w-xl space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              act.save(path, {
                action: step,
                message: text(f, 'message'),
                ...(step === 'REPLY' ? { waitForCustomer: f.has('wait') } : {}),
                ...(step === 'REFUND' ? { amountMinor: paise(f.get('amount')) } : {}),
              });
            }}
          >
            {step === 'REFUND' && (
              <Field
                name="amount"
                label={t('refundAmount')}
                hint={t('refundMost', { amount: money(c.booking!.refundableMinor) })}
                prefix="₹"
                type="number"
                inputMode="decimal"
                step="0.01"
                min="1"
                max={c.booking!.refundableMinor / 100}
                required
                error={act.fieldError('amountMinor')}
              />
            )}
            <TextArea
              name="message"
              label={t(step === 'NOTE' ? 'caseNoteLabel' : 'caseMessage')}
              rows={4}
              required
              minLength={10}
              maxLength={2000}
              error={act.fieldError('message')}
            />
            {step === 'REPLY' && <Check name="wait" label={t('caseWait')} />}
            <Button type="submit" busy={act.busy}>
              {t(`caseDo_${step}`)}
            </Button>
          </form>
        )}
        <FormError error={take.error ?? act.formError} />
      </div>
    </Section>
  );
}
export default function AdminCasePage() {
  const { t, lang } = useT();
  const { id } = useParams<{ id: string }>();
  return (
    <Load<AdminCase> path={`/admin/cases/${id}`} queryKey={['admin-case', id]} every={30_000}>
      {(c) => (
        <div className="max-w-3xl space-y-8">
          <Link href="/admin/cases" className={buttonClass('ghost', '-ml-3 px-3')}>
            <ArrowLeft aria-hidden className="size-4" /> {t('cases')}
          </Link>
          <header className="space-y-3">
            <h1 className="text-3xl font-medium tracking-tight">{t(`caseAbout_${c.category}`)}</h1>
            <p className="flex flex-wrap items-center gap-3">
              <CaseStatus status={c.status} side="staff" />
              <span className="text-muted-strong">
                {[c.reference, c.businessName, dateTime(c.createdAt, lang)].filter(Boolean).join(' · ')}
              </span>
            </p>
            <dl className="grid gap-x-8 gap-y-2 sm:grid-cols-2">
              <div>
                <dt className="text-sm text-muted-strong">{t('customer')}</dt>
                <dd>
                  {[c.customer.name ?? t('noName'), c.customer.phone].filter(Boolean).join(' · ')}{' '}
                  {c.customer.guest && <Badge>{t('source_GUEST')}</Badge>}
                </dd>
              </div>
              <div>
                <dt className="text-sm text-muted-strong">{t('caseHandledBy')}</dt>
                <dd>
                  {c.assignee
                    ? c.assignee.me
                      ? t('you')
                      : (c.assignee.name ?? t('noName'))
                    : t('nobodyYet')}
                </dd>
              </div>
              {c.booking && (
                <>
                  <div>
                    <dt className="text-sm text-muted-strong">{t('booking')}</dt>
                    <dd className="flex flex-wrap items-center gap-2">
                      {c.bookingReference} · {t(`st_${c.booking.status}` as Key)}
                      {c.booking.startedWithoutPin && <Badge tone="warn">{t('caseNoPin')}</Badge>}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-sm text-muted-strong">{t('payPaid')}</dt>
                    <dd className="tabular-nums">{money(c.booking.paidMinor)}</dd>
                  </div>
                </>
              )}
            </dl>
          </header>
          <CaseThread c={c} files={`/admin/cases/${c.id}/files`} />
          <Act c={c} />
        </div>
      )}
    </Load>
  );
}
