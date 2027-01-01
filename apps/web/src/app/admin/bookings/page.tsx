'use client';
import type { AdminBooking, AdminBookingRow, Page } from '@kramik/shared';
import { BOOKING_STATUSES } from '@kramik/shared/values';
import { useState } from 'react';
import { Load, PageTitle, ReasonForm } from '@/components/admin/common';
import { MoneyTotals, PaymentLines } from '@/components/money';
import { More, usePages } from '@/components/pages';
import { text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Badge, Button, Failure, Field, Modal, Select, Skeleton } from '@/components/ui';
import { dateTime } from '@/lib/format';
import type { Key } from '@/lib/i18n';

const TONE = { COMPLETED: 'ok', CANCELLED: 'neutral', NO_SHOW: 'warn' } as const;
const State = ({ status }: { status: string }) => {
  const { t } = useT();
  return <Badge tone={TONE[status as keyof typeof TONE] ?? 'brand'}>{t(`st_${status}` as Key)}</Badge>;
};
function Detail({ id }: { id: string }) {
  const { t, lang } = useT();
  const [stop, setStop] = useState(false);
  return (
    <Load<AdminBooking> path={`/admin/bookings/${id}`} queryKey={['admin-booking', id]}>
      {(b) => (
        <div className="space-y-6">
          <p className="flex flex-wrap items-center gap-3">
            <State status={b.status} /> {b.businessName}, {b.branchName}
          </p>
          <p className="text-muted-strong">{b.customer}</p>
          {b.cancelReason && !/^[A-Z_]+$/.test(b.cancelReason) && <p>{b.cancelReason}</p>}
          <ol className="space-y-1.5">
            {b.events.map((e, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-x-6">
                <span>
                  {t(`ev_${e.type}` as Key)}{' '}
                  <span className="text-muted-strong">· {t(`who_${e.by}` as Key)}</span>
                </span>
                <time dateTime={e.at} className="text-muted-strong tabular-nums">
                  {dateTime(e.at, lang)}
                </time>
              </li>
            ))}
          </ol>
          {b.money && (
            <section className="space-y-3 border-t border-line pt-4">
              <h3 className="font-medium">{t('payment')}</h3>
              <MoneyTotals m={b.money} />
              <PaymentLines payments={b.money.payments} />
            </section>
          )}
          {b.canCancel &&
            (stop ? (
              <ReasonForm
                path={`/admin/bookings/${id}/cancel`}
                note={t('adminCancelNote')}
                refresh={[['admin-booking', id], ['admin-bookings']]}
                submit={t('cancelBooking')}
                onClose={() => setStop(false)}
              />
            ) : (
              <Button variant="secondary" onClick={() => setStop(true)}>
                {t('cancelBooking')}
              </Button>
            ))}
        </div>
      )}
    </Load>
  );
}
export default function AdminBookingsPage() {
  const { t, lang } = useT();
  const [filter, setFilter] = useState({ q: '', status: '' });
  const [open, setOpen] = useState<AdminBookingRow | null>(null);
  const p = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
  const { q, items } = usePages<Page<AdminBookingRow>>(`/admin/bookings?${p}`, ['admin-bookings', filter]);
  return (
    <>
      <PageTitle>{t('bookings')}</PageTitle>
      <form
        role="search"
        className="mb-6 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter({ ...filter, q: text(new FormData(e.currentTarget), 'q') });
        }}
      >
        <div className="min-w-0 flex-1 basis-64">
          <Field name="q" type="search" label={t('findBooking')} hint={t('findBookingHint')} maxLength={80} />
        </div>
        <div className="w-44">
          <Select
            label={t('status')}
            value={filter.status}
            onChange={(e) => setFilter({ ...filter, status: e.target.value })}
          >
            <option value="">{t('allStatuses')}</option>
            {BOOKING_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`st_${s}`)}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" className="min-h-12">
          {t('search')}
        </Button>
      </form>
      {!items ? (
        q.isError ? (
          <Failure error={q.error} retry={() => void q.refetch()} />
        ) : (
          <Skeleton />
        )
      ) : !items.length ? (
        <p className="text-muted-strong">{t('nothingFound')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {items.map((b) => (
            <li key={b.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-4">
              <div className="mr-auto min-w-0">
                <p className="font-medium">
                  {b.businessName} · {t('tokenNo', { n: b.token })}{' '}
                  {b.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
                </p>
                <p className="text-sm text-muted-strong">
                  {[
                    b.reference,
                    b.customer,
                    t(`source_${b.source}`),
                    dateTime(b.scheduledStart ?? b.createdAt, lang),
                  ].join(' · ')}
                </p>
              </div>
              <State status={b.status} />
              <Button
                variant="ghost"
                aria-haspopup="dialog"
                aria-label={`${t('open')}: ${b.reference}`}
                onClick={() => setOpen(b)}
              >
                {t('open')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <More q={q} />
      <Modal title={open?.reference ?? ''} open={!!open} onClose={() => setOpen(null)}>
        {open && <Detail id={open.id} />}
      </Modal>
    </>
  );
}
