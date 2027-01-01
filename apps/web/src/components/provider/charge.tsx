'use client';
import type { PaymentView, ShopMoneyView } from '@kramik/shared';
import { SHOP_MEANS } from '@kramik/shared/values';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { money, paise } from '@/lib/format';
import { useSave } from '@/lib/hooks';
import type { Key } from '@/lib/i18n';
import { MoneyTotals, PaymentLines, payTone, useMoneyChanged } from '../money';
import { useT } from '../providers';
import { Alert, Badge, Button, Choice, Failure, Field, Modal, Skeleton } from '../ui';

/** The money of one booking at the counter: what is left to pay, what was taken, and giving some back. */
function Charge({ bookingId, onClose }: { bookingId: string; onClose: () => void }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const changed = useMoneyChanged();
  const key = ['shop-money', bookingId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<ShopMoneyView>(`/provider/bookings/${bookingId}/payments`),
  });
  const [means, setMeans] = useState<(typeof SHOP_MEANS)[number] | ''>('');
  const [giving, setGiving] = useState(false);
  const done = (m: ShopMoneyView) => {
    qc.setQueryData(key, m);
    setGiving(false);
    changed();
  };
  const pay = useSave<ShopMoneyView>(done);
  const undo = useSave<ShopMoneyView>(done);
  const refund = useSave<ShopMoneyView>(done);
  const m = q.data;
  if (!m)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={3} />;
  const extra = (p: PaymentView) => {
    const back = p.refunds.filter((r) => r.status !== 'FAILED');
    const waiting = p.refunds.find((r) => r.atShop && r.status === 'REQUESTED');
    if (!m.canRecord) return null;
    if (waiting)
      return (
        <Button
          variant="secondary"
          busy={undo.busy}
          onClick={() => undo.save(`/provider/refunds/${waiting.id}/handed-back`)}
        >
          {t('handedBack', { amount: money(waiting.amountMinor) })}
        </Button>
      );
    return !p.confirmed && !back.length ? (
      <Button
        variant="ghost"
        className="-ml-3 px-3"
        busy={undo.busy}
        onClick={() => undo.save(`/provider/payments/${p.id}/undo`)}
      >
        {t('payUndo')}
      </Button>
    ) : null;
  };
  const kept = m.paidMinor - m.refundedMinor - m.refundPendingMinor;
  return (
    <div className="space-y-6">
      <p>
        <Badge tone={payTone(m.state)}>{t(`pay_${m.state}` as Key)}</Badge>
      </p>
      <MoneyTotals m={m} />
      {m.dueMinor > 0 && m.canRecord && (
        <form
          className="space-y-4 border-t border-line pt-5"
          onSubmit={(e) => {
            e.preventDefault();
            pay.save(`/provider/bookings/${bookingId}/payments`, {
              amountMinor: paise(new FormData(e.currentTarget).get('amount')),
              means: means || null,
            });
          }}
        >
          <fieldset>
            <legend className="mb-2 font-medium">{t('payHow')}</legend>
            <div className="grid grid-cols-3 gap-2">
              {SHOP_MEANS.map((k) => (
                <Choice key={k} name="means" checked={means === k} onChange={() => setMeans(k)}>
                  {t(`means_${k}`)}
                </Choice>
              ))}
            </div>
            {pay.fieldError('means') && <p className="mt-1.5 text-sm text-bad-ink">{t('payHowMissing')}</p>}
          </fieldset>
          <Field
            // A new amount is suggested after each payment.
            key={m.dueMinor}
            name="amount"
            label={t('payAmount')}
            type="number"
            inputMode="decimal"
            min={0.01}
            max={m.dueMinor / 100}
            step="0.01"
            required
            defaultValue={m.dueMinor / 100}
            error={pay.fieldError('amountMinor')}
          />
          <p className="text-sm text-muted-strong">{t('payRecordNote')}</p>
          {pay.formError && <Alert>{err(pay.formError)}</Alert>}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={pay.busy}>
              {t('payRecord')}
            </Button>
            <Button variant="ghost" onClick={onClose}>
              {t('payLater')}
            </Button>
          </div>
        </form>
      )}
      {m.payments.length > 0 && <PaymentLines payments={m.payments} extra={extra} />}
      {undo.error && <Alert>{err(undo.error)}</Alert>}
      {m.canRefund &&
        kept > 0 &&
        m.receipt &&
        (giving ? (
          <form
            className="space-y-4 border-t border-line pt-5"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              refund.save(`/provider/bookings/${bookingId}/refund`, {
                amountMinor: paise(f.get('amount')),
                note: String(f.get('note')).trim(),
              });
            }}
          >
            <Field
              name="amount"
              label={t('refundAmount')}
              type="number"
              inputMode="decimal"
              min={0.01}
              max={kept / 100}
              step="0.01"
              required
              error={refund.fieldError('amountMinor')}
            />
            <Field
              name="note"
              label={t('refundReason')}
              required
              minLength={5}
              maxLength={300}
              error={refund.fieldError('note')}
            />
            {refund.formError && <Alert>{err(refund.formError)}</Alert>}
            <div className="flex flex-wrap gap-3">
              <Button type="submit" busy={refund.busy}>
                {t('refundGive')}
              </Button>
              <Button variant="ghost" onClick={() => setGiving(false)}>
                {t('cancel')}
              </Button>
            </div>
          </form>
        ) : (
          <Button variant="secondary" onClick={() => setGiving(true)}>
            {t('refundStart')}
          </Button>
        ))}
    </div>
  );
}
export interface Charged {
  bookingId: string;
  token: number | null;
}
export function ChargeDialog({ of, onClose }: { of: Charged | null; onClose: () => void }) {
  const { t } = useT();
  return (
    <Modal title={of?.token ? t('payFor', { n: of.token }) : t('payment')} open={!!of} onClose={onClose}>
      {of && <Charge key={of.bookingId} bookingId={of.bookingId} onClose={onClose} />}
    </Modal>
  );
}
