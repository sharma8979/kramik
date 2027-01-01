'use client';
import { indianMobile, type OtpRequestOutput } from '@kramik/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { api, ApiError } from '@/lib/api';
import { useT } from './providers';
import { Alert, Button, cn, Field } from './ui';

const schema = z.object({ phone: indianMobile });

/**
 * Proves a mobile number with a one-time code. A code asked for one purpose cannot be used for the other, so a code
 * for a single guest booking never opens an account.
 */
export function PhoneCode({
  purpose,
  title,
  body,
  heading: Heading = 'h1',
  showDevInbox,
  onCode,
}: {
  purpose: 'LOGIN' | 'GUEST' | 'CHANGE_PHONE' | 'RECOVER';
  /** Left out where a dialog already has a name. */
  title?: string;
  body: string;
  heading?: 'h1' | 'h2';
  showDevInbox: boolean;
  onCode: (v: { challengeId: string; code: string }) => Promise<void>;
}) {
  const { t, err } = useT();
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<OtpRequestOutput | null>(null);
  const [code, setCode] = useState('');
  const [wait, setWait] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { phone: '' } });
  const inbox = useQuery({
    queryKey: ['dev-sms', challenge?.challengeId],
    queryFn: () => api<{ code: string }>(`/dev/sms?phone=${encodeURIComponent(phone)}`),
    enabled: showDevInbox && !!challenge,
    retry: false,
  });
  useEffect(() => {
    if (wait <= 0) return;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(err(e));
      if (e instanceof ApiError && e.body.retryAfterSeconds) setWait(e.body.retryAfterSeconds);
    } finally {
      setBusy(false);
    }
  };
  const request = (p: string) =>
    run(async () => {
      const c = await api<OtpRequestOutput>('/auth/otp/request', 'POST', { phone: p, purpose });
      setPhone(p);
      setChallenge(c);
      setCode('');
      setWait(c.resendInSeconds);
    });
  const verify = (e: FormEvent) => {
    e.preventDefault();
    void run(() => onCode({ challengeId: challenge!.challengeId, code }));
  };
  const title1 = Heading === 'h1' ? 'title' : 'heading';

  return !challenge ? (
    <form noValidate className="space-y-5" onSubmit={form.handleSubmit((v) => request(v.phone))}>
      <div>
        {title && <Heading className={title1}>{title}</Heading>}
        <p className={cn('text-muted-strong', title && 'mt-2')}>{body}</p>
      </div>
      <Field
        label={t('mobile')}
        prefix="+91"
        type="tel"
        inputMode="tel"
        autoComplete="tel-national"
        error={form.formState.errors.phone?.message}
        {...form.register('phone')}
      />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" className="w-full" busy={busy}>
        {t('sendCode')}
      </Button>
    </form>
  ) : (
    <form noValidate className="space-y-5" onSubmit={verify}>
      <div>
        {title && <Heading className={title1}>{t('codeTitle')}</Heading>}
        <p className={cn('text-muted-strong', title && 'mt-2')}>
          {t('codeSent')} <span className="whitespace-nowrap text-ink">{phone}</span>
        </p>
      </div>
      {inbox.data && (
        <p className="rounded-xl bg-warn-soft px-3.5 py-3 text-sm text-warn-ink">
          {t('devInbox')} <strong data-testid="dev-code">{inbox.data.code}</strong>
        </p>
      )}
      <Field
        autoFocus
        label={t('code')}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        className="text-2xl tracking-[0.4em] tabular-nums"
        value={code}
        onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
      />
      {error && <Alert>{error}</Alert>}
      <Button type="submit" className="w-full" busy={busy} disabled={code.length !== 6}>
        {t('verify')}
      </Button>
      <div className="flex flex-wrap justify-between gap-2">
        <Button
          variant="ghost"
          className="px-2"
          onClick={() => {
            setChallenge(null);
            setError('');
          }}
        >
          {t('changeNumber')}
        </Button>
        <Button
          variant="ghost"
          className="px-2 tabular-nums"
          disabled={wait > 0 || busy}
          onClick={() => void request(phone)}
        >
          {wait > 0 ? t('resendIn', { s: wait }) : t('resend')}
        </Button>
      </div>
    </form>
  );
}
