'use client';
import type { ReceiptView } from '@kramik/shared';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { MoneyTotals, PaymentLines, payTone } from '@/components/money';
import { useT } from '@/components/providers';
import { Badge, Button, buttonClass, Failure, SignInPrompt, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { clock, dayKey, dayText, money } from '@/lib/format';
import type { Key } from '@/lib/i18n';

/** Printing, or "Save as PDF" in the print window, is the download. The menus are left out on paper. */
export default function ReceiptPage() {
  const { t, lang } = useT();
  const { id } = useParams<{ id: string }>();
  const q = useQuery({
    queryKey: ['receipt', id],
    queryFn: () => api<ReceiptView>(`/bookings/${id}/receipt`),
  });
  const r = q.data;
  if (!r)
    return (
      <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
        {!q.isError ? (
          <Skeleton rows={5} />
        ) : q.error instanceof ApiError && q.error.status === 401 ? (
          <SignInPrompt next={`/bookings/${id}/receipt`} />
        ) : (
          <Failure error={q.error} retry={() => void q.refetch()} />
        )}
      </div>
    );
  const s = r.snapshot;
  const at = (iso: string) => `${dayText(dayKey(iso, s.timezone), lang)}, ${clock(iso, lang, s.timezone)}`;
  const facts: [Key, string | null][] = [
    ['receiptNo', r.number],
    ['receiptDate', at(r.issuedAt)],
    ['reference', s.reference],
    ['whoComing', s.attendee],
    ['startedLabel', s.startedAt && at(s.startedAt)],
    ['endedLabel', s.endedAt && at(s.endedAt)],
  ];
  return (
    <article className="mx-auto max-w-2xl space-y-8 px-4 py-8 sm:px-6 md:py-12 print:py-0">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-3xl font-medium tracking-tight">{t('receipt')}</h1>
          <p className="mt-2 text-lg font-medium">
            {s.businessName} {s.isDemo && <Badge tone="warn">{t('demo')}</Badge>}
          </p>
          <p className="text-muted-strong">{s.address}</p>
          {s.phone && <p className="text-muted-strong">{s.phone}</p>}
        </div>
        <Badge tone={payTone(r.money.state)}>{t(`pay_${r.money.state}` as Key)}</Badge>
      </header>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {facts.map(
          ([k, v]) =>
            v && (
              <div key={k}>
                <dt className="text-sm text-muted-strong">{t(k)}</dt>
                <dd className="font-medium tabular-nums">{v}</dd>
              </div>
            ),
        )}
      </dl>
      <section aria-label={t('services')}>
        <ul className="divide-y divide-line border-y border-line">
          {s.items.map((i) => (
            <li key={i.name} className="flex justify-between gap-6 py-3">
              <span>{(lang === 'hi' && i.nameHi) || i.name}</span>
              <span className="tabular-nums">{i.amountMinor === null ? '' : money(i.amountMinor)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-3 space-y-1.5">
          {(
            [
              ['receiptAgreed', s.agreedMinor],
              ['receiptFinal', s.finalMinor],
              ['receiptFee', s.feeMinor],
              ['receiptOff', -r.waivedMinor],
            ] as [Key, number][]
          )
            .filter(([k, v]) => v || k === 'receiptFinal')
            .map(([k, v]) => (
              <div key={k} className="flex justify-between gap-6">
                <dt className="text-muted-strong">{t(k)}</dt>
                <dd className="tabular-nums">{money(v)}</dd>
              </div>
            ))}
        </dl>
      </section>
      <section aria-labelledby="paid" className="space-y-3 border-t border-line pt-6">
        <h2 id="paid" className="text-xl font-medium">
          {t('payment')}
        </h2>
        <MoneyTotals m={r.money} />
        <PaymentLines payments={r.money.payments} />
      </section>
      <p className="text-sm text-muted-strong">{t('receiptNote')}</p>
      <div className="flex flex-wrap gap-3 print:hidden">
        <Button onClick={() => window.print()}>{t('receiptPrint')}</Button>
        <Link href={`/support/new?booking=${id}`} className={buttonClass('secondary')}>
          {t('receiptWrong')}
        </Link>
        <Link href={`/bookings/${id}`} className={buttonClass('ghost', 'px-2')}>
          {t('seeBooking')}
        </Link>
      </div>
    </article>
  );
}
