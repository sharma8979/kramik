'use client';
import type { HealthView, RiskSignal } from '@kramik/shared';
import { CircleAlert, CircleCheck, CircleHelp } from 'lucide-react';
import { Load, PageTitle } from '@/components/admin/common';
import { Table, Tiles } from '@/components/chart';
import { useT } from '@/components/providers';
import { Section } from '@/components/ui';
import { dateTime } from '@/lib/format';
import { useMe } from '@/lib/hooks';

function Part({ p }: { p: HealthView['parts'][number] }) {
  const { t, lang } = useT();
  const [Icon, tone, word] =
    p.ok === null
      ? ([CircleHelp, 'text-muted-strong', 'healthUnknown'] as const)
      : p.ok
        ? ([CircleCheck, 'text-ok-ink', 'healthOk'] as const)
        : ([CircleAlert, 'text-bad-ink', 'healthBad'] as const);
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <Icon aria-hidden className={`size-5 ${tone}`} />
      <span className="mr-auto font-medium">{t(`part_${p.key}`)}</span>
      <span className="text-muted-strong tabular-nums">
        {[
          t(word),
          p.ms !== null && `${p.ms} ms`,
          p.lastSeen && t('lastSeen', { time: dateTime(p.lastSeen, lang) }),
        ]
          .filter(Boolean)
          .join(' · ')}
      </span>
    </li>
  );
}
export default function HealthPage() {
  const { t } = useT();
  const seesRisk = useMe().data?.memberships.some((m) => m.permissions.includes('platform.businesses'));
  return (
    <>
      <PageTitle note={t('healthNote')}>{t('health')}</PageTitle>
      <Load<HealthView> path="/admin/health" queryKey={['admin-health']} every={15_000}>
        {(h) => (
          <div className="space-y-10">
            <ul className="divide-y divide-line border-y border-line">
              {h.parts.map((p) => (
                <Part key={p.key} p={p} />
              ))}
            </ul>
            <Tiles
              items={[
                { label: t('healthRequests'), value: h.requests.perMinute },
                { label: t('healthErrors'), value: `${h.requests.errorPercent}%` },
                { label: t('healthP95'), value: h.requests.p95Ms === null ? '—' : `${h.requests.p95Ms} ms` },
                { label: t('healthQueues'), value: `${h.queues.open - h.queues.stale} / ${h.queues.open}` },
                {
                  label: t('healthOutbox'),
                  value: h.outbox.waiting,
                  note: t('healthOldest', { n: h.outbox.oldestSeconds }),
                },
                { label: t('healthDead'), value: h.outbox.dead },
                { label: t('healthMessages'), value: h.messages.queued + h.messages.failed },
                { label: t('msgGivenUp'), value: h.messages.dead },
              ]}
            />
            <Section id="adapters" title={t('adapters')} note={t('adaptersNote')}>
              <Table
                label={t('adapters')}
                head={[t('adapterFor'), t('adapterNow')]}
                rows={(['sms', 'push', 'payments', 'storage'] as const).map((k) => ({
                  key: k,
                  cells: [
                    t(`adapter_${k}`),
                    ['dev', 'simulator'].includes(h.adapters[k])
                      ? t(k === 'storage' ? 'adapterLocal' : 'adapterTest')
                      : h.adapters[k],
                  ],
                }))}
              />
            </Section>
          </div>
        )}
      </Load>
      {seesRisk && (
        <div className="mt-10">
          <Section id="risk" title={t('risk')} note={t('riskNote')}>
            <Load<RiskSignal[]> path="/admin/risk" queryKey={['admin-risk']}>
              {(rows) =>
                rows.length ? (
                  <ul className="divide-y divide-line border-y border-line">
                    {rows.map((r) => (
                      <li key={`${r.kind}${r.businessId ?? r.customerId}`} className="py-3">
                        <span className="font-medium">{r.subject}</span>
                        <span className="block text-muted-strong tabular-nums">
                          {t(`risk_${r.kind}`, { n: r.n, of: r.of ?? '' })}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-muted-strong">{t('riskNone')}</p>
                )
              }
            </Load>
          </Section>
        </div>
      )}
    </>
  );
}
