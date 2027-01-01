'use client';
import type { AdminBusinessView, BusinessStatusResult, Page } from '@kramik/shared';
import { VERIFICATION_STATUSES } from '@kramik/shared/values';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ReasonForm } from '@/components/admin/common';
import { More, usePages } from '@/components/pages';
import { FormError, StatusBadge, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Badge, Button, Check, Failure, Field, Select, Skeleton, TextArea } from '@/components/ui';
import { useSave } from '@/lib/hooks';

type Open = { id: string; what: 'status' | 'transfer' };
function Change({ b, done }: { b: AdminBusinessView; done: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const action = b.status === 'SUSPENDED' ? 'REACTIVATE' : 'SUSPEND';
  const [result, setResult] = useState<BusinessStatusResult | null>(null);
  const finish = () => {
    void qc.invalidateQueries({ queryKey: ['admin-businesses'] });
    done();
  };
  const { save, busy, fieldError, formError } = useSave<BusinessStatusResult>((r) => {
    // The result stays on the screen until it is read, because open bookings need someone to act.
    if (r.cancelled || r.open) setResult(r);
    else finish();
  });
  if (result)
    return (
      <div role="status" className="mt-4 space-y-3">
        <p>{t('suspendResult', { a: result.cancelled, b: result.open })}</p>
        <Button variant="secondary" onClick={finish}>
          {t('close')}
        </Button>
      </div>
    );
  return (
    <form
      className="mt-4 max-w-xl space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        save(`/admin/businesses/${b.id}/status`, {
          action,
          reason: text(f, 'reason'),
          cancelOpen: f.has('cancelOpen'),
        });
      }}
    >
      {action === 'SUSPEND' && (
        <>
          <p className="text-muted-strong">{t('suspendNote')}</p>
          <Check name="cancelOpen" label={t('suspendCancel')} />
        </>
      )}
      <TextArea
        name="reason"
        label={t('reasonAudit')}
        required
        minLength={10}
        maxLength={500}
        error={fieldError('reason')}
      />
      <FormError error={formError} />
      <div className="flex gap-3">
        <Button type="submit" busy={busy}>
          {t('confirm')}
        </Button>
        <Button variant="ghost" onClick={done}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
export default function BusinessesPage() {
  const { t } = useT();
  const [filter, setFilter] = useState({ q: '', status: '' });
  const [open, setOpen] = useState<Open | null>(null);
  const p = new URLSearchParams(Object.entries(filter).filter(([, v]) => v));
  const { q, items: rows } = usePages<Page<AdminBusinessView>>(`/admin/businesses?${p}`, [
    'admin-businesses',
    filter,
  ]);
  return (
    <>
      <h1 className="mb-6 text-3xl font-medium tracking-tight">{t('businesses')}</h1>
      <form
        role="search"
        className="mb-6 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          setFilter({ ...filter, q: text(new FormData(e.currentTarget), 'q') });
        }}
      >
        <div className="min-w-0 flex-1 basis-56">
          <Field name="q" type="search" label={t('businessName')} />
        </div>
        <div className="w-44">
          <Select
            label={t('status')}
            value={filter.status}
            onChange={(e) => setFilter({ ...filter, status: e.target.value })}
          >
            <option value="">{t('allStatuses')}</option>
            {VERIFICATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`status_${s}`)}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" className="min-h-12">
          {t('search')}
        </Button>
      </form>
      {q.isError && !rows ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !rows ? (
        <Skeleton />
      ) : !rows.length ? (
        <p className="text-muted-strong">{t('queueEmpty')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {rows.map((b) => (
            <li key={b.id} className="py-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="mr-auto min-w-0">
                  <h2 className="font-medium">
                    {b.name} {b.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
                  </h2>
                  <p className="text-muted-strong">
                    {b.categoryName}
                    {b.locality && `, ${b.locality}`}
                  </p>
                </div>
                <StatusBadge status={b.status} />
                {(b.status === 'VERIFIED' || b.status === 'SUSPENDED') && open?.id !== b.id && (
                  <Button
                    variant="ghost"
                    aria-label={`${t(b.status === 'VERIFIED' ? 'SUSPEND' : 'REACTIVATE')}: ${b.name}`}
                    onClick={() => setOpen({ id: b.id, what: 'status' })}
                  >
                    {t(b.status === 'VERIFIED' ? 'SUSPEND' : 'REACTIVATE')}
                  </Button>
                )}
                {open?.id !== b.id && (
                  <Button
                    variant="ghost"
                    aria-label={`${t('transfer')}: ${b.name}`}
                    onClick={() => setOpen({ id: b.id, what: 'transfer' })}
                  >
                    {t('transfer')}
                  </Button>
                )}
              </div>
              {open?.id === b.id && open.what === 'status' && <Change b={b} done={() => setOpen(null)} />}
              {open?.id === b.id && open.what === 'transfer' && (
                <div className="mt-4">
                  <ReasonForm
                    path={`/admin/businesses/${b.id}/transfer`}
                    note={t('transferNote')}
                    submit={t('transfer')}
                    body={(f) => ({ phone: text(f, 'phone') })}
                    refresh={[['admin-businesses']]}
                    onClose={() => setOpen(null)}
                  >
                    {(fieldError) => (
                      <Field
                        name="phone"
                        label={t('transferTo')}
                        prefix="+91"
                        type="tel"
                        inputMode="numeric"
                        required
                        error={fieldError('phone')}
                      />
                    )}
                  </ReasonForm>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <More q={q} />
    </>
  );
}
