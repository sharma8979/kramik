'use client';
import type { AdminFinance, FinanceCaseView } from '@kramik/shared';
import { useState } from 'react';
import { Load, PageTitle, ReasonForm } from '@/components/admin/common';
import { Table, Tiles } from '@/components/chart';
import { useT } from '@/components/providers';
import { lastDays, RangePicker } from '@/components/range';
import { Badge, Button, cn, Section } from '@/components/ui';
import { download } from '@/lib/api';
import { dateTime, money } from '@/lib/format';

function Case({ c }: { c: FinanceCaseView }) {
  const { t, lang } = useT();
  const [open, setOpen] = useState<'resolve' | 'retry' | null>(null);
  return (
    <li className="space-y-4 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="mr-auto min-w-0">
          <p className="font-medium">
            {t(`finance_${c.kind}`)} {c.amountMinor !== null && `· ${money(c.amountMinor)}`}
          </p>
          <p className="text-sm text-muted-strong">
            {[c.businessName, c.bookingReference, dateTime(c.createdAt, lang)].filter(Boolean).join(' · ')}
          </p>
          <p className="max-w-xl text-sm text-muted-strong">{c.resolution ?? t(`financeNote_${c.kind}`)}</p>
        </div>
        {c.status === 'RESOLVED' ? (
          <Badge tone="ok">{t('case_RESOLVED')}</Badge>
        ) : (
          !open && (
            <div className="flex flex-wrap gap-2">
              {c.canRetry && (
                <Button variant="secondary" onClick={() => setOpen('retry')}>
                  {t('refundRetry')}
                </Button>
              )}
              <Button variant="ghost" onClick={() => setOpen('resolve')}>
                {t('financeResolve')}
              </Button>
            </div>
          )
        )}
      </div>
      {open && (
        <ReasonForm
          path={
            open === 'retry'
              ? `/admin/finance/refunds/${c.refundId}/retry`
              : `/admin/finance/cases/${c.id}/resolve`
          }
          note={t(open === 'retry' ? 'refundRetryNote' : 'financeResolveNote')}
          submit={t(open === 'retry' ? 'refundRetry' : 'financeResolve')}
          refresh={[['admin-finance'], ['admin-overview']]}
          onClose={() => setOpen(null)}
        />
      )}
    </li>
  );
}
export default function FinancePage() {
  const { t, lang } = useT();
  const [range, setRange] = useState(() => lastDays(30));
  const query = `from=${range.from}&to=${range.to}`;
  const when = (iso: string) => <span className="whitespace-nowrap tabular-nums">{dateTime(iso, lang)}</span>;
  const shop = (r: { businessName: string; isDemo: boolean }) => (
    <>
      {r.businessName || '—'} {r.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
    </>
  );
  return (
    <>
      <PageTitle>{t('finance')}</PageTitle>
      <RangePicker value={range} onChange={setRange}>
        <Button
          variant="secondary"
          className="min-h-12"
          onClick={() =>
            void download(
              `/admin/finance/export.csv?${query}`,
              `kramik-payments-${range.from}-${range.to}.csv`,
            )
          }
        >
          {t('downloadCsv')}
        </Button>
      </RangePicker>
      <Load<AdminFinance> path={`/admin/finance?${query}`} queryKey={['admin-finance', range]} every={30_000}>
        {(f, fresh) => (
          <div
            aria-busy={!fresh}
            className={cn('mt-8 space-y-10 transition-opacity', !fresh && 'opacity-60')}
          >
            {f.simulated && (
              <p className="max-w-2xl rounded-lg bg-warn-soft px-4 py-3 text-warn-ink">{t('financeTest')}</p>
            )}
            <Tiles
              items={[
                { label: t('repOnline'), value: money(f.totals.onlineMinor) },
                { label: t('repShop'), value: money(f.totals.atShopMinor) },
                { label: t('payRefunded'), value: money(f.totals.refundedMinor) },
                { label: t('payRefundWay'), value: money(f.totals.refundPendingMinor) },
                { label: t('financeUnsettled'), value: money(f.totals.unsettledMinor) },
                { label: t('financeOpenOrders'), value: f.totals.openOrders },
              ]}
            />
            <Section id="cases" title={t('financeCases')} note={t('financeCasesNote')}>
              {f.cases.length ? (
                <ul className="divide-y divide-line border-y border-line">
                  {f.cases.map((c) => (
                    <Case key={c.id} c={c} />
                  ))}
                </ul>
              ) : (
                <p className="text-muted-strong">{t('financeCasesNone')}</p>
              )}
            </Section>
            <Section id="payments" title={t('payTaken')}>
              {f.payments.length ? (
                <Table
                  label={t('payTaken')}
                  head={[t('when'), t('business'), t('reference'), t('payHow'), t('payWho'), t('amount')]}
                  numeric={[5]}
                  rows={f.payments.map((p) => ({
                    key: p.id,
                    cells: [
                      when(p.at),
                      shop(p),
                      p.reference ?? '—',
                      t(`means_${p.means}`),
                      t(p.confirmed ? 'payConfirmed' : 'payRecorded'),
                      money(p.amountMinor),
                    ],
                  }))}
                />
              ) : (
                <p className="text-muted-strong">{t('payNone')}</p>
              )}
            </Section>
            {f.refunds.length > 0 && (
              <Section id="refunds" title={t('payRefunds')}>
                <Table
                  label={t('payRefunds')}
                  head={[t('when'), t('business'), t('reference'), t('reason'), t('status'), t('amount')]}
                  numeric={[5]}
                  rows={f.refunds.map((r) => ({
                    key: r.id,
                    cells: [
                      when(r.at),
                      shop(r),
                      r.reference ?? '—',
                      t(`refundWhy_${r.reason}`),
                      t(r.atShop ? `refundShop_${r.status}` : `refund_${r.status}`),
                      money(r.amountMinor),
                    ],
                  }))}
                />
              </Section>
            )}
            <Section id="events" title={t('financeEvents')} note={t('financeEventsNote')}>
              {f.events.length ? (
                <Table
                  label={t('financeEvents')}
                  head={[t('when'), t('action'), t('result')]}
                  rows={f.events.map((e) => ({ key: e.id, cells: [when(e.at), e.type, e.outcome ?? '—'] }))}
                />
              ) : (
                <p className="text-muted-strong">{t('financeEventsNone')}</p>
              )}
            </Section>
            {(f.payments.length >= f.limit || f.refunds.length >= f.limit) && (
              <p className="text-sm text-muted-strong">{t('payLimit', { n: f.limit })}</p>
            )}
          </div>
        )}
      </Load>
    </>
  );
}
