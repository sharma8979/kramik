'use client';
import type { Measured, ReportView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import { Download } from 'lucide-react';
import { useState } from 'react';
import { api, download } from '@/lib/api';
import { dayText, hourText, money } from '@/lib/format';
import type { Key } from '@/lib/i18n';
import { Columns, Table, Tiles } from '../chart';
import { useT } from '../providers';
import { lastDays, RangePicker } from '../range';
import { Alert, Badge, Button, cn, Failure, Section, Select, Skeleton } from '../ui';

const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
const FACTS = [
  ['onTime', '%'],
  ['withinEstimate', '%'],
  ['estimateMissMin', 'min'],
  ['waitMedianMin', 'min'],
  ['withoutPin', '%'],
  ['repeat', '%'],
  ['rating', '/ 5'],
] as const;

export function Reports({ branchId }: { branchId: string }) {
  const { t, lang, err } = useT();
  const [range, setRange] = useState(() => lastDays(30));
  const [serviceId, setService] = useState('');
  const [staffId, setStaff] = useState('');
  const [failed, setFailed] = useState<unknown>(null);
  const query = new URLSearchParams({
    ...range,
    ...(serviceId && { serviceId }),
    ...(staffId && { staffId }),
  }).toString();
  const q = useQuery({
    queryKey: ['report', branchId, query],
    queryFn: () => api<ReportView>(`/provider/branches/${branchId}/reports?${query}`),
    placeholderData: (p) => p,
  });
  const r = q.data;
  if (!r)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={6} />;
  const { counts: c, money: m, quality } = r;
  const enough = (v: Measured, unit: string) =>
    v.value === null ? (
      <span className="text-muted-strong">{t('tooFew', { n: v.n, min: r.minSample })}</span>
    ) : (
      <>
        <span className="font-medium">
          {unit === '%' ? `${v.value}%` : `${v.value} ${unit === 'min' ? t('minShort') : unit}`}
        </span>{' '}
        <span className="text-sm text-muted-strong">{t('basedOn', { n: v.n })}</span>
      </>
    );
  const short = (v: Measured) => (v.value === null ? '–' : v.value);
  const from = Math.min(...r.hours.map((h) => h.hour), 9);
  const to = Math.max(...r.hours.map((h) => h.hour), 18);
  const day = (d: string) =>
    new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    }).format(new Date(`${d}T00:00:00Z`));
  const visits = t('visitsUnit');
  const cash: [Key, number][] = m
    ? [
        ['repValue', m.serviceValueMinor],
        ['repFees', m.feesMinor],
        ['repOnline', m.paidOnlineMinor],
        ['repShop', m.paidAtShopMinor],
        ['payRefunded', m.refundedMinor],
        ['payRefundWay', m.refundPendingMinor],
        ['payDue', m.dueMinor],
        ['repSettled', m.settledMinor],
      ]
    : [];
  return (
    <div className="space-y-10">
      <div className="space-y-4">
        <h2 className="flex flex-wrap items-center gap-3 text-2xl font-medium tracking-tight">
          {t('reports')} {r.branch.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
        </h2>
        <RangePicker value={range} onChange={setRange}>
          <div className="w-48">
            <Select label={t('service')} value={serviceId} onChange={(e) => setService(e.target.value)}>
              <option value="">{t('allStatuses')}</option>
              {r.filters.services.map((s) => (
                <option key={s.id} value={s.id}>
                  {(lang === 'hi' && s.nameHi) || s.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="w-48">
            <Select label={t('withStaff')} value={staffId} onChange={(e) => setStaff(e.target.value)}>
              <option value="">{t('allStatuses')}</option>
              {r.filters.staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <Button
            variant="secondary"
            className="min-h-12"
            onClick={() => {
              setFailed(null);
              download(
                `/provider/branches/${branchId}/reports.csv?${query}`,
                `kramik-report-${range.from}-${range.to}.csv`,
              ).catch(setFailed);
            }}
          >
            <Download aria-hidden className="size-4" /> {t('downloadCsv')}
          </Button>
        </RangePicker>
        {failed !== null && <Alert>{err(failed)}</Alert>}
        {q.isError && <Alert>{err(q.error)}</Alert>}
      </div>
      <div
        aria-busy={q.isPlaceholderData}
        className={cn('space-y-10 transition-opacity', q.isPlaceholderData && 'opacity-50')}
      >
        <Tiles
          items={[
            { label: t('st_COMPLETED'), value: c.completed },
            { label: t('st_CANCELLED'), value: c.cancelled },
            { label: t('st_NO_SHOW'), value: c.noShow },
            {
              label: t('repBooked'),
              value: c.booked,
              note: t('repSources', { a: c.online, b: c.qr, c: c.walkIn }),
            },
          ]}
        />
        {!c.booked ? (
          <p className="text-lg">{t('repNothing')}</p>
        ) : (
          <>
            <Columns
              title={t('repDays')}
              unit={visits}
              bars={r.days.map((d) => ({
                key: d.date,
                label: dayText(d.date, lang),
                short: day(d.date),
                value: d.completed,
                note:
                  d.cancelled || d.noShow || d.open
                    ? t('repDayNote', { a: d.cancelled, b: d.noShow, c: d.open })
                    : undefined,
              }))}
            />
            <div className="grid gap-10 md:grid-cols-2">
              <Columns
                title={t('repHours')}
                unit={visits}
                bars={Array.from({ length: to - from + 1 }, (_, i) => ({
                  key: String(from + i),
                  label: hourText(from + i, lang),
                  short: hourText(from + i, lang),
                  value: r.hours.find((h) => h.hour === from + i)?.visits ?? 0,
                }))}
              />
              <Columns
                title={t('repWeek')}
                unit={visits}
                bars={WEEK.map((d, i) => ({
                  key: d,
                  label: t(`day_${d}`),
                  short: t(`day_${d}`).slice(0, lang === 'hi' ? undefined : 3),
                  value: r.weekdays.find((w) => w.day === i + 1)?.visits ?? 0,
                }))}
              />
            </div>
          </>
        )}
        {m && (
          <Section id="rep-money" title={t('repMoney')} note={t('repMoneyNote')}>
            <dl className="grid gap-x-10 sm:grid-cols-2">
              {cash.map(([k, v]) => (
                <div key={k} className="flex justify-between gap-6 border-b border-line py-2.5">
                  <dt className="text-muted-strong">{t(k)}</dt>
                  <dd className="font-medium tabular-nums">{money(v)}</dd>
                </div>
              ))}
            </dl>
          </Section>
        )}
        <Section id="rep-quality" title={t('repQuality')} note={t('repQualityNote', { min: r.minSample })}>
          <dl>
            {FACTS.map(([k, unit]) => (
              <div key={k} className="flex flex-wrap justify-between gap-x-6 border-b border-line py-2.5">
                <dt>{t(`q_${k}`)}</dt>
                <dd className="tabular-nums">{enough(quality[k], unit)}</dd>
              </div>
            ))}
          </dl>
        </Section>
        {r.services.length > 0 && (
          <Section id="rep-services" title={t('services')} note={t('repServicesNote')}>
            <Table
              label={t('services')}
              head={[t('service'), t('st_COMPLETED'), t('repPlanned'), t('repMedian'), t('repP80')]}
              numeric={[1, 2, 3, 4]}
              rows={r.services.map((s) => ({
                key: s.id,
                cells: [
                  (lang === 'hi' && s.nameHi) || s.name,
                  s.completed,
                  short(s.plannedMin),
                  short(s.medianMin),
                  short(s.p80Min),
                ],
              }))}
            />
          </Section>
        )}
        {r.staff.length > 0 && (
          <Section id="rep-staff" title={t('team')} note={t('repStaffNote')}>
            <Table
              label={t('team')}
              head={[t('personName'), t('st_COMPLETED'), t('repBusy'), t('repShift'), t('repShare')]}
              numeric={[1, 2, 3, 4]}
              rows={r.staff.map((s) => ({
                key: s.id,
                cells: [
                  s.name,
                  s.completed,
                  t('hoursNumber', { n: (s.busyMinutes / 60).toFixed(1) }),
                  t('hoursNumber', { n: (s.shiftMinutes / 60).toFixed(1) }),
                  s.shiftMinutes ? `${Math.round((s.busyMinutes / s.shiftMinutes) * 100)}%` : '–',
                ],
              }))}
            />
          </Section>
        )}
      </div>
    </div>
  );
}
