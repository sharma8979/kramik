'use client';
import type { MyReview } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Star } from 'lucide-react';
import { useState } from 'react';
import { useT } from '@/components/providers';
import { Alert, Button, cn, Failure, Section, Skeleton, TextArea } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useSave } from '@/lib/hooks';

export function Stars({ rating }: { rating: number }) {
  const { t } = useT();
  return (
    <span role="img" aria-label={t('starsOf', { n: rating })} className="inline-flex gap-0.5">
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          aria-hidden
          className={cn('size-4', n <= rating ? 'fill-ink text-ink' : 'text-control')}
        />
      ))}
    </span>
  );
}
/** Five radio buttons that look like stars, so keyboards and screen readers can choose as well. */
function StarChoice({
  value,
  onChange,
  error,
}: {
  value: number;
  onChange: (n: number) => void;
  error?: string;
}) {
  const { t } = useT();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-medium">{t('reviewStars')}</legend>
      <div className="flex">
        {[1, 2, 3, 4, 5].map((n) => (
          <label
            key={n}
            className="flex size-12 cursor-pointer items-center justify-center rounded-lg has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-brand"
          >
            <input
              type="radio"
              name="rating"
              value={n}
              checked={value === n}
              onChange={() => onChange(n)}
              className="sr-only"
              aria-label={t('starsOf', { n })}
            />
            <Star
              aria-hidden
              className={cn('size-7', n <= value ? 'fill-brand text-brand' : 'text-control')}
            />
          </label>
        ))}
      </div>
      {error && <p className="mt-1.5 text-sm text-bad-ink">{error}</p>}
    </fieldset>
  );
}
/** One review for one finished visit. It can be changed for a while, and the shop's answer shows below it. */
export function ReviewSection({ bookingId }: { bookingId: string }) {
  const { t, lang, err } = useT();
  const qc = useQueryClient();
  const key = ['review', bookingId];
  const q = useQuery({ queryKey: key, queryFn: () => api<MyReview>(`/bookings/${bookingId}/review`) });
  const [editing, setEditing] = useState(false);
  const [rating, setRating] = useState<number | null>(null);
  const save = useSave<MyReview>((v) => {
    qc.setQueryData(key, v);
    setEditing(false);
    setRating(null);
  });
  if (!q.data)
    return (
      <Section id="review" title={t('yourReview')}>
        {q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={1} />}
      </Section>
    );
  const { allowed, reason, review, editableUntil } = q.data;
  const form = allowed && (editing || !review);
  const chosen = rating ?? review?.rating ?? 0;
  return (
    <Section id="review" title={t('yourReview')} note={form ? t('reviewNote') : undefined}>
      {review && !form && (
        <div className="space-y-3">
          <Stars rating={review.rating} />
          {review.comment && <p className="whitespace-pre-line">{review.comment}</p>}
          {review.response && (
            <div className="border-l-2 border-line pl-4">
              <p className="text-sm text-muted-strong">{t('shopAnswer')}</p>
              <p className="whitespace-pre-line">{review.response}</p>
            </div>
          )}
          {allowed && (
            <div className="flex flex-wrap items-center gap-x-4">
              <Button variant="secondary" onClick={() => setEditing(true)}>
                {t('reviewChange')}
              </Button>
              {editableUntil && (
                <span className="text-sm text-muted-strong">
                  {t('reviewUntil', { date: dateTime(editableUntil, lang, 'date') })}
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {!allowed && reason && <p className="text-muted-strong">{err(new Error(reason))}</p>}
      {form && (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const comment = String(new FormData(e.currentTarget).get('comment')).trim();
            save.save(`/bookings/${bookingId}/review`, { rating: chosen, comment: comment || null });
          }}
        >
          <StarChoice value={chosen} onChange={setRating} error={save.fieldError('rating')} />
          <TextArea
            name="comment"
            label={t('reviewComment')}
            hint={t('optional')}
            maxLength={1000}
            defaultValue={review?.comment ?? ''}
            error={save.fieldError('comment')}
          />
          {save.formError && <Alert>{err(save.formError)}</Alert>}
          <div className="flex gap-3">
            <Button type="submit" busy={save.busy}>
              {t('reviewSend')}
            </Button>
            {review && (
              <Button variant="ghost" onClick={() => setEditing(false)}>
                {t('cancel')}
              </Button>
            )}
          </div>
        </form>
      )}
    </Section>
  );
}
