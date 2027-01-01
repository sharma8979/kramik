'use client';
import type { ShopPayments } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { api, download } from '@/lib/api';
import { dayAndTime, money } from '@/lib/format';
import { Table, Tiles } from '../chart';
import { useT } from '../providers';
import { lastDays, RangePicker } from '../range';
import { Alert, Button, cn, Failure, Section, Skeleton } from '../ui';
import { useBranch } from './branch-frame';
import { ChargeDialog, type Charged } from './charge';

/** Unpaid visits shown at first, so that a long list does not hide the rest of the page. */
const FEW = 10;

/** Every payment and refund of a branch. What staff wrote down is always kept apart from what a payment company confirmed. */
export function Payments({ branchId }: { branchId: string }) {
  const { t, lang, err } = useT();
  const { can } = useBranch(branchId);
  const [range, setRange] = useState(() => lastDays(30));
  const [open, setOpen] = useState<Charged | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [all, setAll] = useState(false);
  const query = new URLSearchParams({ ...range }).toString();
  const q = useQuery({
    queryKey: ['shop-payments', branchId, query],
    queryFn: () => api<ShopPayments>(`/provider/branches/${branchId}/payments?${query}`),
    refetchInterval: 60_000,
    placeholderData: (p) => p,
  });
  const p = q.data;
  if (!p)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={5} />;
  const at = (iso: string) => dayAndTime(iso, lang, p.branch.timezone, p.now, t);
  const { totals: s } = p;
  const back = p.refunds.filter((r) => r.atShop && r.status === 'REQUESTED');
  const see = (bookingId: string | null, token: number | null, reference: string | null) =>
    bookingId ? (
      <button
        type="button"
        aria-haspopup="dialog"
        className="min-h-6 text-brand-dark underline underline-offset-4"
        onClick={() => setOpen({ bookingId, token })}
      >
        {reference}
      </button>
    ) : (
      (reference ?? '–')
    );
  return (
    <div className="space-y-10">
      <div className="space-y-4">
        <h2 className="text-2xl font-medium tracking-tight">{t('payments')}</h2>
        <RangePicker value={range} onChange={setRange}>
          <Button
            variant="secondary"
            className="min-h-12"
            onClick={() => {
              setFailed(null);
              download(
                `/provider/branches/${branchId}/payments.csv?${query}`,
                `kramik-payments-${range.from}-${range.to}.csv`,
              ).catch(setFailed);
            }}
          >
            <Download aria-hidden className="size-4" /> {t('downloadCsv')}
          </Button>
        </RangePicker>
        {failed !== null && <Alert>{err(failed)}</Alert>}
        {q.isError && <Alert>{err(q.error)}</Alert>}
      </div>
      <div className={cn('space-y-10 transition-opacity', q.isPlaceholderData && 'opacity-50')}>
        <Tiles
          items={[
            { label: t('repShop'), value: money(s.atShopMinor) },
            {
              label: t('repOnline'),
              value: money(s.onlineMinor),
              note: s.unsettledMinor ? t('payUnsettled', { amount: money(s.unsettledMinor) }) : undefined,
            },
            {
              label: t('payRefunded'),
              value: money(s.refundedMinor),
              note: s.refundPendingMinor ? t('payOnWay', { amount: money(s.refundPendingMinor) }) : undefined,
            },
            {
              label: t('payDue'),
              value: money(s.dueMinor),
              note: s.dueCount ? t('payDueCount', { n: s.dueCount }) : undefined,
            },
          ]}
        />
        {p.unpaid.length > 0 && (
          <Section id="unpaid" title={t('payUnpaid')} note={t('payUnpaidNote')}>
            <ul className="divide-y divide-line border-y border-line">
              {(all ? p.unpaid : p.unpaid.slice(0, FEW)).map((u) => (
                <li key={u.bookingId} className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
                  <span className="mr-auto">
                    <span className="font-medium">{t('tokenNo', { n: u.token })}</span>
                    <span className="block text-sm text-muted-strong tabular-nums">
                      {at(u.at)} · {u.reference}
                    </span>
                  </span>
                  <span className="font-medium tabular-nums">{money(u.dueMinor)}</span>
                  {can('payments.record') && (
                    <Button
                      variant="secondary"
                      aria-haspopup="dialog"
                      aria-label={`${t('payRecord')}: ${t('tokenNo', { n: u.token })}`}
                      onClick={() => setOpen(u)}
                    >
                      {t('payRecord')}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {!all && p.unpaid.length > FEW && (
              <Button variant="secondary" className="mt-4" onClick={() => setAll(true)}>
                {t('payShowAll', { n: p.unpaid.length })}
              </Button>
            )}
          </Section>
        )}
        {back.length > 0 && (
          <Section id="back" title={t('payBack')} note={t('payBackNote')}>
            <ul className="divide-y divide-line border-y border-line">
              {back.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-6 gap-y-2 py-3">
                  <span className="mr-auto">
                    {t(`refundWhy_${r.reason}`)}
                    <span className="block text-sm text-muted-strong tabular-nums">
                      {at(r.at)} · {see(r.bookingId, null, r.reference)}
                    </span>
                  </span>
                  <span className="font-medium tabular-nums">{money(r.amountMinor)}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
        <Section id="taken" title={t('payTaken')}>
          {p.payments.length ? (
            <Table
              label={t('payTaken')}
              head={[t('when'), t('reference'), t('payHow'), t('payWho'), t('amount')]}
              numeric={[4]}
              rows={p.payments.map((x) => ({
                key: x.id,
                cells: [
                  <span key="t" className="whitespace-nowrap tabular-nums">
                    {at(x.at)}
                  </span>,
                  see(x.bookingId, x.token, x.reference),
                  t(`means_${x.means}`),
                  t(x.confirmed ? 'payConfirmed' : 'payRecorded'),
                  <>
                    {money(x.amountMinor)}
                    {x.refundedMinor > 0 && (
                      <span className="block text-sm text-muted-strong">− {money(x.refundedMinor)}</span>
                    )}
                  </>,
                ],
              }))}
            />
          ) : (
            <p className="text-muted-strong">{t('payNone')}</p>
          )}
        </Section>
        {p.refunds.length > 0 && (
          <Section id="refunds" title={t('payRefunds')}>
            <Table
              label={t('payRefunds')}
              head={[t('when'), t('reference'), t('reason'), t('status'), t('amount')]}
              numeric={[4]}
              rows={p.refunds.map((r) => ({
                key: r.id,
                cells: [
                  <span key="t" className="whitespace-nowrap tabular-nums">
                    {at(r.at)}
                  </span>,
                  see(r.bookingId, null, r.reference),
                  t(`refundWhy_${r.reason}`),
                  t(r.atShop ? `refundShop_${r.status}` : `refund_${r.status}`),
                  money(r.amountMinor),
                ],
              }))}
            />
          </Section>
        )}
        {(p.payments.length >= p.limit || p.refunds.length >= p.limit) && (
          <p className="text-sm text-muted-strong">{t('payLimit', { n: p.limit })}</p>
        )}
      </div>
      <ChargeDialog of={open} onClose={() => setOpen(null)} />
    </div>
  );
}
