'use client';
import type { MoneyView, PaymentView, PayOrderView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useT } from '@/components/providers';
import { Alert, Badge, Button, buttonClass, Failure, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime, money } from '@/lib/format';
import type { Key } from '@/lib/i18n';
import { useSave } from '@/lib/hooks';

export const payTone = (state: string) =>
  state === 'PAID' || state === 'REFUNDED' || state === 'NOT_REQUIRED'
    ? 'ok'
    : state === 'UNPAID'
      ? 'neutral'
      : 'warn';
/** What was paid and given back, with who says so. */
export function PaymentLines({
  payments,
  extra,
}: {
  payments: PaymentView[];
  extra?: (p: PaymentView) => React.ReactNode;
}) {
  const { t, lang } = useT();
  return (
    <ul className="divide-y divide-line">
      {payments.map((p) => (
        <li key={p.id} className="space-y-2 py-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <span>
              {t(`means_${p.means}`)}{' '}
              <span className="block text-sm text-muted-strong">
                {dateTime(p.at, lang)} · {t(p.confirmed ? 'payConfirmed' : 'payRecorded')}
                {p.simulated && ` · ${t('payTest')}`}
              </span>
            </span>
            <span className="font-medium tabular-nums">{money(p.amountMinor)}</span>
          </div>
          {p.refunds.map((r) => (
            <div key={r.id} className="flex flex-wrap items-baseline justify-between gap-x-6 text-sm">
              <span className="text-muted-strong">
                {t(r.atShop ? `refundShop_${r.status}` : `refund_${r.status}`)} · {t(`refundWhy_${r.reason}`)}{' '}
                · {dateTime(r.updatedAt, lang)}
              </span>
              <span className="tabular-nums">− {money(r.amountMinor)}</span>
            </div>
          ))}
          {extra?.(p)}
        </li>
      ))}
    </ul>
  );
}
export function MoneyTotals({ m }: { m: MoneyView }) {
  const { t } = useT();
  const rows: [Key, number][] = [
    ['payOwed', m.owedMinor],
    ['payPaid', m.paidMinor],
    ...(m.refundedMinor ? [['payRefunded', m.refundedMinor] as [Key, number]] : []),
    ...(m.refundPendingMinor ? [['payRefundWay', m.refundPendingMinor] as [Key, number]] : []),
    ...(m.dueMinor ? [['payDue', m.dueMinor] as [Key, number]] : []),
  ];
  return (
    <dl className="space-y-1.5">
      {rows.map(([k, v]) => (
        <div key={k} className="flex justify-between gap-6">
          <dt className="text-muted-strong">{t(k)}</dt>
          <dd className="font-medium tabular-nums">{money(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The customer's money for one booking: what is owed, what arrived, and what is on its way back. */
export function BookingMoney({ bookingId, version }: { bookingId: string; version: string }) {
  const { t } = useT();
  const router = useRouter();
  const q = useQuery({
    // A new state of the booking asks again, so a payment at the counter shows without reloading.
    queryKey: ['money', bookingId, version],
    queryFn: () => api<MoneyView>(`/bookings/${bookingId}/payments`),
    refetchInterval: (x) => {
      const m = x.state.data;
      return m?.refundPendingMinor || m?.openOrderId ? 5_000 : m?.dueMinor ? 15_000 : 60_000;
    },
    placeholderData: (old) => old,
  });
  const pay = useSave<PayOrderView>((o) => router.push(`/pay/${o.id}`));
  const m = q.data;
  if (!m)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={1} />;
  return (
    <div className="space-y-4">
      <p>
        <Badge tone={payTone(m.state)}>{t(`pay_${m.state}` as Key)}</Badge>
      </p>
      <MoneyTotals m={m} />
      {m.payments.length > 0 && <PaymentLines payments={m.payments} />}
      {m.failure && <Alert>{t('payFailed')}</Alert>}
      {pay.formError && <PayError error={pay.formError} />}
      <div className="flex flex-wrap gap-3">
        {m.online && (
          <Button busy={pay.busy} onClick={() => pay.save('/payments/orders', { bookingId })}>
            {t('payOnlineNow', { amount: money(m.dueMinor) })}
          </Button>
        )}
        {m.receipt && (
          <Link href={`/bookings/${bookingId}/receipt`} className={buttonClass('secondary')}>
            {t('receipt')}
          </Link>
        )}
        <Link href={`/support/new?booking=${bookingId}`} className={buttonClass('ghost', 'px-2')}>
          {t('getHelp')}
        </Link>
      </div>
      {m.dueMinor > 0 && !m.online && <p className="text-sm text-muted-strong">{t('payAtShopNote')}</p>}
    </div>
  );
}
function PayError({ error }: { error: unknown }) {
  const { err } = useT();
  return <Alert>{err(error)}</Alert>;
}
/** Everything that shows money of this booking asks again. */
export const useMoneyChanged = () => {
  const qc = useQueryClient();
  return () => {
    for (const k of ['money', 'booking', 'shop-money', 'shop-payments'])
      void qc.invalidateQueries({ queryKey: [k] });
  };
};
