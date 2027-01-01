'use client';
import type { BookingView, QuoteView } from '@kramik/shared';
import { money, priceText, type T } from '@/lib/format';
import { useT } from '../providers';

/** What the customer pays, or an honest range when the shop only gives one. */
export const totalText = (q: Pick<QuoteView, 'totalMinor' | 'maxTotalMinor'>, t: T) =>
  q.maxTotalMinor === null
    ? q.totalMinor
      ? t('from', { price: money(q.totalMinor) })
      : t('priceOnRequest')
    : q.maxTotalMinor > q.totalMinor
      ? `${money(q.totalMinor)} – ${money(q.maxTotalMinor)}`
      : money(q.totalMinor);

export function QuoteTable({ quote }: { quote: QuoteView }) {
  const { t, lang } = useT();
  return (
    <dl className="divide-y divide-line border-y border-line">
      {quote.items.map((i) => (
        <div key={i.serviceId} className="flex justify-between gap-4 py-3">
          <dt className="min-w-0">
            {(lang === 'hi' && i.nameHi) || i.name}
            <span className="block text-sm text-muted-strong">{t('aboutMin', { n: i.durationMin })}</span>
          </dt>
          <dd className="font-medium whitespace-nowrap tabular-nums">{priceText(i.pricing, t)}</dd>
        </div>
      ))}
      <div className="flex justify-between gap-4 py-3">
        <dt className="font-medium">{t('total')}</dt>
        <dd className="text-lg font-medium whitespace-nowrap tabular-nums">{totalText(quote, t)}</dd>
      </div>
    </dl>
  );
}
export function PolicyNotes({
  policy,
  mode,
  estimate,
  atShop,
}: {
  policy: BookingView['policy'];
  mode: BookingView['track']['mode'];
  estimate: boolean;
  /** Nothing is paid online for this booking. */
  atShop: boolean;
}) {
  const { t } = useT();
  const { freeUntilMinutesBefore, lateFeePercent } = policy.cancellation;
  return (
    <ul className="space-y-1.5 text-muted-strong">
      {estimate && <li>{t('priceAtShop')}</li>}
      {atShop && <li>{t('payAtShopNote')}</li>}
      {mode !== 'DROP_OFF' && <li>{t('policyGrace', { n: policy.graceMinutes })}</li>}
      {mode === 'FIXED' && <li>{t('policyCancel', { n: freeUntilMinutesBefore })}</li>}
      {mode === 'FIXED' && lateFeePercent > 0 && <li>{t('policyFee', { n: lateFeePercent })}</li>}
    </ul>
  );
}
