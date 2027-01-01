'use client';
import type { PayOrderView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FlaskConical, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useT } from '@/components/providers';
import { Alert, Button, buttonClass, Failure, SignInPrompt, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { countdown, money } from '@/lib/format';
import { useSave, useServerNow } from '@/lib/hooks';

/**
 * Stands where a payment company's page will be. It never asks for a card number or a UPI PIN. What it shows as paid
 * is only what the server recorded from a signed message, never what a button said.
 */
export function Pay({ id }: { id: string }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const key = ['pay', id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<PayOrderView>(`/payments/orders/${id}`),
    refetchInterval: (x) => (x.state.data?.status === 'OPEN' ? 3_000 : false),
  });
  const act = useSave<PayOrderView>((o) => {
    qc.setQueryData(key, o);
    void qc.invalidateQueries({ queryKey: ['money'] });
    void qc.invalidateQueries({ queryKey: ['booking'] });
  });
  const now = useServerNow(q.data?.now, q.dataUpdatedAt);
  const o = q.data;
  if (!o)
    return q.isError ? (
      q.error instanceof ApiError && q.error.status === 401 ? (
        <SignInPrompt next={`/pay/${id}`} />
      ) : (
        <Failure error={q.error} retry={() => void q.refetch()} />
      )
    ) : (
      <Skeleton rows={4} />
    );
  const left = o.expiresAt ? Date.parse(o.expiresAt) - now : null;
  const seeBooking = o.bookingId && (
    <Link href={`/bookings/${o.bookingId}`} className={buttonClass()}>
      {t('seeBooking')}
    </Link>
  );
  if (o.status !== 'OPEN')
    return (
      <div role="status" className="space-y-4">
        {o.status === 'PAID' ? (
          <CheckCircle2 aria-hidden className="size-10 text-ok-ink" />
        ) : (
          <RotateCcw aria-hidden className="size-10 text-warn-ink" />
        )}
        <h1 className="text-3xl font-medium tracking-tight">
          {t(o.status === 'PAID' ? 'payDone' : o.status === 'RETURNED' ? 'payReturned' : 'payEnded')}
        </h1>
        <p className="text-muted-strong">
          {o.status === 'PAID'
            ? t(o.bookingId ? 'payDoneBody' : 'payDoneWait', { amount: money(o.amountMinor), shop: o.shop })
            : o.status === 'RETURNED'
              ? t('payReturnedBody', { amount: money(o.amountMinor) })
              : t('payEndedBody')}
        </p>
        <div className="flex flex-wrap gap-3">
          {seeBooking}
          {!(o.bookingId && o.status === 'PAID') && (
            <Link href={`/book/${o.branchId}`} className={buttonClass(o.bookingId ? 'secondary' : 'primary')}>
              {t('bookAgain')}
            </Link>
          )}
        </div>
      </div>
    );
  return (
    <div className="space-y-6">
      <header>
        <p className="text-muted-strong">
          {o.shop}, {o.locality}
        </p>
        <h1 className="mt-1 text-3xl font-medium tracking-tight">
          {t('payTitle', { amount: money(o.amountMinor) })}
        </h1>
        {o.amountMinor < o.totalMinor && (
          <p className="mt-1 text-muted-strong">
            {t('payRest', { rest: money(o.totalMinor - o.amountMinor) })}
          </p>
        )}
      </header>
      {left !== null && !o.bookingId && (
        <p className="rounded-lg bg-brand-soft px-4 py-3 text-brand-dark tabular-nums">
          {t('payHeld', { time: countdown(left) })}
        </p>
      )}
      {o.failure && !act.busy && <Alert>{t('payFailed')}</Alert>}
      {act.formError && <Alert>{err(act.formError)}</Alert>}
      {o.simulated ? (
        <section
          aria-labelledby="test"
          className="space-y-4 rounded-2xl border border-dashed border-control p-5"
        >
          <h2 id="test" className="flex items-center gap-2 font-medium">
            <FlaskConical aria-hidden className="size-5" /> {t('payTestTitle')}
          </h2>
          <p className="text-muted-strong">{t('payTestBody')}</p>
          <div className="flex flex-wrap gap-3">
            <Button busy={act.busy} onClick={() => act.save(`/dev/payments/${o.id}`, { result: 'captured' })}>
              {t('payTestOk')}
            </Button>
            <Button
              variant="secondary"
              busy={act.busy}
              onClick={() => act.save(`/dev/payments/${o.id}`, { result: 'failed' })}
            >
              {t('payTestFail')}
            </Button>
          </div>
        </section>
      ) : (
        <Alert>{t('payNoProvider')}</Alert>
      )}
      <p className="text-sm text-muted-strong">{t('payRules')}</p>
      {seeBooking}
    </div>
  );
}
