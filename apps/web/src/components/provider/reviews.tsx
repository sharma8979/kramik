'use client';
import type { ShopReview, ShopReviews } from '@kramik/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSave } from '@/lib/hooks';
import { useT } from '../providers';
import { More, usePages } from '../pages';
import { ReportReview, ReviewBody, StarSummary } from '../reviews';
import { Alert, Badge, Button, Failure, Skeleton, TextArea } from '../ui';

function Reply({ r, onDone }: { r: ShopReview; onDone: () => void }) {
  const { t, err } = useT();
  const save = useSave<null>(onDone);
  return (
    <form
      className="max-w-2xl space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        save.save(`/provider/reviews/${r.id}/response`, {
          text: String(new FormData(e.currentTarget).get('text')).trim(),
        });
      }}
    >
      <TextArea
        name="text"
        label={t('reviewReply')}
        required
        minLength={2}
        maxLength={1000}
        defaultValue={r.response ?? ''}
        error={save.fieldError('text')}
      />
      <p className="text-sm text-muted-strong">{t('reviewReplyNote')}</p>
      {save.formError && <Alert>{err(save.formError)}</Alert>}
      <div className="flex gap-3">
        <Button type="submit" busy={save.busy}>
          {t('reviewReplySend')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
/** Shops can answer and report, but never remove a review. */
export function ShopReviewList({ businessId }: { businessId: string }) {
  const { t } = useT();
  const qc = useQueryClient();
  const key = ['shop-reviews', businessId];
  const { q, first, items } = usePages<ShopReviews>(`/provider/businesses/${businessId}/reviews`, key);
  const [reply, setReply] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  if (!first || !items)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={4} />;
  const again = () => void qc.invalidateQueries({ queryKey: key });
  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-medium tracking-tight">{t('reviews')}</h2>
      {first.summary.count > 0 && <StarSummary s={first.summary} />}
      <p className="max-w-2xl text-muted-strong">{t('reviewShopNote')}</p>
      {!items.length ? (
        <p className="border-y border-line py-6 text-lg">{t('noReviews')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {items.map((r) => (
            <li key={r.id} className="space-y-3 py-5">
              <ReviewBody r={reply === r.id ? { ...r, response: null } : r}>
                <p className="flex flex-wrap items-center gap-3 text-sm text-muted-strong">
                  {r.reference}
                  {r.hidden && <Badge tone="warn">{t('reviewHidden')}</Badge>}
                  {r.reported && !r.hidden && <Badge>{t('reviewReportedShort')}</Badge>}
                </p>
              </ReviewBody>
              {reply === r.id ? (
                <Reply
                  r={r}
                  onDone={() => {
                    setReply(null);
                    again();
                  }}
                />
              ) : (
                !r.hidden && (
                  <div className="flex flex-wrap gap-2">
                    {first.canReply && (
                      <Button variant="secondary" onClick={() => setReply(r.id)}>
                        {t(r.response ? 'reviewReplyChange' : 'reviewReply')}
                      </Button>
                    )}
                    {!r.reported && (
                      <Button variant="ghost" onClick={() => setReport(r.id)}>
                        {t('reviewReport')}
                      </Button>
                    )}
                  </div>
                )
              )}
            </li>
          ))}
        </ul>
      )}
      <More q={q} />
      <ReportReview
        key={report}
        id={report}
        onClose={() => {
          setReport(null);
          again();
        }}
      />
    </div>
  );
}
