'use client';
import type { AdminOverview } from '@kramik/shared';
import { AlertTriangle, CircleCheck } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { Load, PageTitle } from '@/components/admin/common';
import { Columns, Table, Tiles } from '@/components/chart';
import { useT } from '@/components/providers';
import { Button, cn, Section } from '@/components/ui';
import { dateTime, dayText } from '@/lib/format';

/** Where a person can do something about it. */
const WHERE: Partial<Record<AdminOverview['alerts'][number]['key'], string>> = {
  MONEY_CASES: '/admin/finance',
  REFUNDS_FAILED: '/admin/finance',
  CASES_WAITING: '/admin/cases',
  VERIFICATION_WAITING: '/admin/verification',
  REVIEWS_REPORTED: '/admin/reviews',
};
const DAYS = [7, 14, 30, 90];

export default function OverviewPage() {
  const { t, lang } = useT();
  const [days, setDays] = useState(14);
  return (
    <>
      <PageTitle>{t('overview')}</PageTitle>
      <div role="group" aria-label={t('rangeLabel')} className="mb-8 flex flex-wrap gap-1">
        {DAYS.map((n) => (
          <Button
            key={n}
            variant={n === days ? 'primary' : 'secondary'}
            aria-pressed={n === days}
            className="px-4"
            onClick={() => setDays(n)}
          >
            {t('rangeDays', { n })}
          </Button>
        ))}
      </div>
      <Load<AdminOverview>
        path={`/admin/overview?days=${days}`}
        queryKey={['admin-overview', days]}
        every={60_000}
      >
        {(o, fresh) => (
          <div aria-busy={!fresh} className={cn('space-y-10 transition-opacity', !fresh && 'opacity-60')}>
            <section aria-labelledby="attention" className="space-y-3">
              <h2 id="attention" className="text-xl font-medium">
                {t('attention')}
              </h2>
              {o.alerts.length ? (
                <ul className="divide-y divide-line border-y border-line">
                  {o.alerts.map((a) => (
                    <li key={a.key} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
                      <AlertTriangle aria-hidden className="size-5 shrink-0 text-warn-ink" />
                      <span className="mr-auto">
                        {t(`alert_${a.key}`, { n: a.n })}
                        {a.since && (
                          <span className="block text-sm text-muted-strong">
                            {t('since', { time: dateTime(a.since, lang) })}
                          </span>
                        )}
                      </span>
                      {WHERE[a.key] && (
                        <Link className="underline underline-offset-4" href={WHERE[a.key]!}>
                          {t('open')}
                          <span className="sr-only">: {t(`alert_${a.key}`, { n: a.n })}</span>
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="flex items-center gap-2">
                  <CircleCheck aria-hidden className="size-5 text-ok-ink" /> {t('attentionNone')}
                </p>
              )}
            </section>
            {o.demoIncluded && <p className="text-sm text-muted-strong">{t('demoIncluded')}</p>}
            <Tiles
              items={[
                { label: t('statOpenQueues'), value: o.totals.openQueues },
                { label: t('statWaiting'), value: o.totals.waitingNow },
                { label: t('statInService'), value: o.totals.inServiceNow },
                { label: t('statPending'), value: o.totals.pending },
                { label: t('statBusinesses'), value: o.totals.businesses },
                { label: t('statSuspended'), value: o.totals.suspended },
                { label: t('statCustomers'), value: o.totals.customers },
                { label: t('statNewCustomers'), value: o.totals.newCustomers },
              ]}
            />
            <Columns
              title={t('visitsPerDay')}
              unit={t('visitsUnit')}
              bars={o.bookings.map((d) => ({
                key: d.date,
                label: dayText(d.date, lang, 'long'),
                short: dayText(d.date, lang).replace(/^\S+\s/, ''),
                value: d.completed,
                note: t('repDayNote', { a: d.cancelled, b: d.noShow, c: d.open }),
              }))}
            />
            <Section id="sources" title={t('bySource')}>
              <Table
                label={t('bySource')}
                head={[t('source'), t('bookings')]}
                numeric={[1]}
                rows={o.sources.map((s) => ({ key: s.source, cells: [t(`source_${s.source}`), s.n] }))}
              />
            </Section>
            <Section id="categories" title={t('byCategory')}>
              <Table
                label={t('byCategory')}
                head={[t('category'), t('businesses'), t('bookings')]}
                numeric={[1, 2]}
                rows={o.categories.map((c) => ({
                  key: c.id,
                  cells: [(lang === 'hi' && c.nameHi) || c.name, c.businesses, c.bookings],
                }))}
              />
            </Section>
            <Section id="messages" title={t('messagesOut')} note={t('messagesOutNote')}>
              <Tiles
                items={[
                  { label: t('msgSent'), value: o.messages.sent },
                  { label: t('msgDelivered'), value: o.messages.delivered },
                  { label: t('msgFailed'), value: o.messages.failed },
                ]}
              />
            </Section>
          </div>
        )}
      </Load>
    </>
  );
}
