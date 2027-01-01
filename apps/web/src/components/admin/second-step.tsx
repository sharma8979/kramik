'use client';
import type { SecondStepSetup, SecondStepView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ShieldCheck } from 'lucide-react';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';
import { useT } from '../providers';
import { Qr } from '../qr';
import { Alert, Button, card, cn, Failure, Field, Section, Skeleton } from '../ui';

const KEY = ['second-step'];
const useSecondStep = (enabled = true) =>
  useQuery({
    queryKey: KEY,
    queryFn: () => api<SecondStepView>('/auth/second-step'),
    enabled,
    staleTime: 60_000,
  });

function CodeForm({ submit }: { submit: string }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const check = useSave<SecondStepView>((s) => {
    qc.setQueryData(KEY, s);
    // What was refused before can be loaded now.
    void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] !== KEY[0] });
  });
  return (
    <form
      className="max-w-xs space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        check.save('/auth/second-step/check', {
          code: String(new FormData(e.currentTarget).get('code')).replace(/\s/g, ''),
        });
      }}
    >
      <Field
        name="code"
        label={t('stepCode')}
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="[0-9 ]{6,7}"
        maxLength={7}
        required
        error={check.fieldError('code')}
      />
      {check.formError && <Alert>{err(check.formError)}</Alert>}
      <Button type="submit" busy={check.busy}>
        {submit}
      </Button>
    </form>
  );
}
function SetUp() {
  const { t, err } = useT();
  const start = useSave<SecondStepSetup>();
  const made = start.data;
  if (!made)
    return (
      <div className="space-y-4">
        {start.formError && <Alert>{err(start.formError)}</Alert>}
        <Button busy={start.busy} onClick={() => start.save('/auth/second-step/setup')}>
          {t('stepSetUp')}
        </Button>
      </div>
    );
  return (
    <ol className="list-decimal space-y-6 pl-5">
      <li>
        <p>{t('stepScan')}</p>
        <Qr value={made.uri} label={t('stepQr')} className="my-3 size-48 rounded-lg border border-line" />
        <p className="text-sm text-muted-strong">
          {t('stepByHand')} <span className="font-medium break-all text-ink">{made.secret}</span>
        </p>
      </li>
      <li>
        <p className="mb-3">{t('stepFirstCode')}</p>
        <CodeForm submit={t('stepFinish')} />
      </li>
    </ol>
  );
}
/** Stands before every page for people who run Kramik, once an authenticator app is set up or required. */
export function SecondStepGate({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useT();
  const q = useSecondStep();
  const s = q.data;
  if (!s)
    return (
      <div className={className}>
        {q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton />}
      </div>
    );
  if (!s.staff || s.passed || (!s.on && !s.required)) return children;
  return (
    <div className={className}>
      <div className={cn(card, 'mx-auto max-w-xl space-y-6 p-5 sm:p-8')}>
        <h1 className="title">{t('stepTitle')}</h1>
        <p className="text-muted-strong">{t(s.on ? 'stepAsk' : 'stepWhy')}</p>
        {s.on ? <CodeForm submit={t('stepContinue')} /> : <SetUp />}
        {s.on && <p className="text-sm text-muted-strong">{t('stepLost')}</p>}
      </div>
    </div>
  );
}
/** On the account page, for people who run Kramik. */
export function SecondStepCard() {
  const { t } = useT();
  const q = useSecondStep();
  if (!q.data?.staff) return null;
  return (
    <Section id="second-step" title={t('stepTitle')}>
      {q.data.on ? (
        <p className="flex items-center gap-2">
          <ShieldCheck aria-hidden className="size-5 text-ok-ink" /> {t('stepOn')}
        </p>
      ) : (
        <div className="space-y-4">
          <p className="text-muted-strong">{t('stepWhy')}</p>
          <SetUp />
        </div>
      )}
    </Section>
  );
}
