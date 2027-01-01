'use client';
import type { ReviewItem, ReviewPage, ReviewSummary } from '@kramik/shared';
import { REVIEW_FAULTS } from '@kramik/shared/values';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { dateTime } from '@/lib/format';
import { useMe, useSave } from '@/lib/hooks';
import { Stars } from './booking/review';
import { More, usePages } from './pages';
import { useT } from './providers';
import { Alert, Button, Choice, Failure, Field, Modal, Skeleton } from './ui';

/** How many people gave each number of stars. Always all five rows, so a few bad visits are never hidden. */
export function StarSummary({ s }: { s: ReviewSummary }) {
  const { t } = useT();
  const most = Math.max(...s.stars);
  return (
    <div className="flex flex-wrap items-center gap-x-10 gap-y-4">
      <p>
        <span className="block text-4xl font-medium tracking-tight">{s.average?.toFixed(1)}</span>
        <span className="text-muted-strong">{t('reviewsCount', { n: s.count })}</span>
      </p>
      <dl className="min-w-56 flex-1 space-y-1.5 text-sm">
        {[5, 4, 3, 2, 1].map((n) => (
          <div key={n} className="flex items-center gap-3">
            <dt className="w-20 whitespace-nowrap">{t('starsOf', { n })}</dt>
            <dd className="flex flex-1 items-center gap-3 tabular-nums">
              <span aria-hidden className="h-2 max-w-60 flex-1 rounded-full bg-line">
                <span
                  className="block h-2 rounded-full bg-brand"
                  style={{ width: `${most ? (s.stars[n - 1]! / most) * 100 : 0}%` }}
                />
              </span>
              <span className="w-8">{s.stars[n - 1]}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
export function ReviewBody({ r, children }: { r: ReviewItem; children?: ReactNode }) {
  const { t, lang } = useT();
  return (
    <article className="space-y-2">
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Stars rating={r.rating} />
        <span className="font-medium">{r.author ?? t('reviewGuest')}</span>
        <span className="text-sm text-muted-strong">
          {dateTime(r.at, lang, 'date')}
          {r.edited && ` · ${t('reviewEdited')}`}
        </span>
      </p>
      {r.comment && <p className="max-w-2xl break-words whitespace-pre-line">{r.comment}</p>}
      {r.response && (
        <div className="max-w-2xl border-l-2 border-line pl-4">
          <p className="text-sm text-muted-strong">{t('shopAnswer')}</p>
          <p className="break-words whitespace-pre-line">{r.response}</p>
        </div>
      )}
      {children}
    </article>
  );
}
/** Reporting asks a person at Kramik to look. "I do not like it" is not among the reasons. */
export function ReportReview({ id, onClose }: { id: string | null; onClose: (sent: boolean) => void }) {
  const { t, err } = useT();
  const [fault, setFault] = useState('');
  const send = useSave<null>(() => onClose(true));
  return (
    <Modal title={t('reviewReport')} open={!!id} onClose={() => onClose(false)}>
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault();
          send.save(`/reviews/${id}/report`, {
            reason: fault,
            note: String(new FormData(e.currentTarget).get('note')).trim() || null,
          });
        }}
      >
        <p>{t('reviewReportBody')}</p>
        <div role="radiogroup" aria-label={t('reviewReport')} className="space-y-2">
          {REVIEW_FAULTS.map((f) => (
            <Choice key={f} name="fault" checked={fault === f} onChange={() => setFault(f)}>
              {t(`fault_${f}`)}
            </Choice>
          ))}
        </div>
        <Field name="note" label={t('reviewReportNote')} hint={t('optional')} maxLength={300} />
        {send.error && <Alert>{err(send.error)}</Alert>}
        <Button type="submit" busy={send.busy} disabled={!fault}>
          {t('reviewReportSend')}
        </Button>
      </form>
    </Modal>
  );
}
/** What people say about a shop. Only finished visits can be reviewed, and low ratings stay. */
export function PublicReviews({ id }: { id: string }) {
  const { t } = useT();
  const me = useMe();
  const { q, first, items } = usePages<ReviewPage>(`/businesses/${id}/reviews`, ['reviews', id]);
  const [report, setReport] = useState<string | null>(null);
  const [sent, setSent] = useState<string[]>([]);
  if (!first || !items)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={2} />;
  const { summary } = first;
  if (!summary.count) return <p className="text-muted-strong">{t('noReviews')}</p>;
  return (
    <div className="space-y-6">
      <StarSummary s={summary} />
      <p className="text-sm text-muted-strong">{t('reviewsRule')}</p>
      <ul className="divide-y divide-line border-y border-line">
        {items.map((r) => (
          <li key={r.id} className="py-5">
            <ReviewBody r={r}>
              {sent.includes(r.id) ? (
                <p role="status" className="text-sm text-ok-ink">
                  {t('reviewReported')}
                </p>
              ) : me.data ? (
                <Button variant="ghost" className="-ml-3 px-3 text-sm" onClick={() => setReport(r.id)}>
                  {t('reviewReport')}
                </Button>
              ) : null}
            </ReviewBody>
          </li>
        ))}
      </ul>
      <More q={q} />
      <ReportReview
        key={report}
        id={report}
        onClose={(done) => {
          if (done && report) setSent([...sent, report]);
          setReport(null);
        }}
      />
      {me.data === null && (
        <p className="text-sm text-muted-strong">
          <Link className="underline underline-offset-4" href={`/auth?next=/businesses/${id}`}>
            {t('signIn')}
          </Link>{' '}
          {t('reviewReportSignIn')}
        </p>
      )}
    </div>
  );
}
