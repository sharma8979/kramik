'use client';
import { indianMobile, type OtpRequestOutput } from '@kramik/shared';
import { zodResolver } from '@hookform/resolvers/zod';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { useForm } from 'react-hook-form';
import { z } from 'zod';
import { useT } from '@/components/providers';
import { Alert, Button, Field } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

const schema = z.object({ phone: indianMobile });

export function AuthForm({ next, showDevInbox }: { next: string; showDevInbox: boolean }) {
  const { t, lang, err } = useT();
  const router = useRouter();
  const qc = useQueryClient();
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
      const c = await api<OtpRequestOutput>('/auth/otp/request', 'POST', { phone: p });
      setPhone(p);
      setChallenge(c);
      setCode('');
      setWait(c.resendInSeconds);
    });
  const verify = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api('/auth/otp/verify', 'POST', { challengeId: challenge!.challengeId, code });
      // The language chosen on this device wins; the account remembers it for the next one.
      await api('/me', 'PATCH', { language: lang }).catch(() => undefined);
      await qc.invalidateQueries({ queryKey: ['me'] });
      router.replace(next);
    });
  };
  const phoneError = form.formState.errors.phone?.message;

  return (
    <div className="mx-auto max-w-md px-4 py-12 sm:py-20">
      {!challenge ? (
        <form noValidate className="space-y-5" onSubmit={form.handleSubmit((v) => request(v.phone))}>
          <div>
            <h1 className="text-3xl font-medium tracking-tight">{t('authTitle')}</h1>
            <p className="mt-2 text-muted-strong">{t('authBody')}</p>
          </div>
          <Field
            label={t('mobile')}
            prefix="+91"
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            error={phoneError}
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
            <h1 className="text-3xl font-medium tracking-tight">{t('codeTitle')}</h1>
            <p className="mt-2 text-muted-strong">
              {t('codeSent')} <span className="whitespace-nowrap text-ink">{phone}</span>
            </p>
          </div>
          {inbox.data && (
            <p className="rounded-lg bg-warn-soft px-3.5 py-3 text-sm text-warn-ink">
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
      )}
    </div>
  );
}
