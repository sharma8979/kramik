'use client';
import type { AdminReview, Page } from '@kramik/shared';
import { REVIEW_FAULTS } from '@kramik/shared/values';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { PageTitle } from '@/components/admin/common';
import { More, usePages } from '@/components/pages';
import { FormError, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { ReviewBody } from '@/components/reviews';
import { Badge, Button, Choice, Failure, Select, Skeleton, TextArea } from '@/components/ui';
import { dateTime } from '@/lib/format';
import { useSave } from '@/lib/hooks';
import type { Key } from '@/lib/i18n';

/** Hiding needs a rule that was broken. "It is negative" cannot be chosen, by design. */
function Decide({ r, onDone }: { r: AdminReview; onDone: () => void }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [choice, setChoice] = useState('');
  const s = useSave(() => {
    void qc.invalidateQueries({ queryKey: ['admin-reviews'] });
    onDone();
  });
  return (
    <form
      className="max-w-xl space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const note = text(new FormData(e.currentTarget), 'note');
        s.save(
          `/admin/reviews/${r.id}/decision`,
          choice === 'KEEP' ? { action: 'KEEP', note } : { action: 'HIDE', fault: choice, note },
        );
      }}
    >
      <div role="radiogroup" aria-label={t('reviewDecide')} className="space-y-2">
        <Choice name="choice" checked={choice === 'KEEP'} onChange={() => setChoice('KEEP')}>
          {t('reviewKeep')}
        </Choice>
        {REVIEW_FAULTS.map((f) => (
          <Choice key={f} name="choice" checked={choice === f} onChange={() => setChoice(f)}>
            {t('reviewHide', { why: t(`fault_${f}`) })}
          </Choice>
        ))}
      </div>
      <TextArea
        name="note"
        label={t('reasonAudit')}
        required
        minLength={5}
        maxLength={300}
        error={s.fieldError('note')}
      />
      <FormError error={s.formError} />
      <div className="flex gap-3">
        <Button type="submit" busy={s.busy} disabled={!choice}>
          {t('confirm')}
        </Button>
        <Button variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
export default function AdminReviewsPage() {
  const { t, lang } = useT();
  const [scope, setScope] = useState('reported');
  const [open, setOpen] = useState<string | null>(null);
  const { q, items } = usePages<Page<AdminReview>>(`/admin/reviews?scope=${scope}`, ['admin-reviews', scope]);
  return (
    <>
      <PageTitle note={t('reviewsAdminNote')}>{t('reviews')}</PageTitle>
      <div className="mb-6 w-56">
        <Select label={t('show')} value={scope} onChange={(e) => setScope(e.target.value)}>
          {(['reported', 'hidden', 'all'] as const).map((s) => (
            <option key={s} value={s}>
              {t(`scope_${s}`)}
            </option>
          ))}
        </Select>
      </div>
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
          {items.map((r) => (
            <li key={r.id} className="space-y-4 py-5">
              <p className="flex flex-wrap items-center gap-3 font-medium">
                {r.businessName}
                {r.hiddenReason && <Badge tone="warn">{t(`fault_${r.hiddenReason}` as Key)}</Badge>}
              </p>
              <ReviewBody r={r} />
              {r.reports.length > 0 && (
                <div>
                  <h2 className="text-sm text-muted-strong">{t('reviewReports')}</h2>
                  <ul>
                    {r.reports.map((x, i) => (
                      <li key={i}>
                        {t(`fault_${x.reason}`)}
                        <span className="text-muted-strong">
                          {' '}
                          · {t(x.byShop ? 'caseShop' : 'customer')} · {dateTime(x.at, lang)}
                        </span>
                        {x.note && <span className="block break-words">{x.note}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {r.versions.length > 1 && (
                <details>
                  <summary className="cursor-pointer py-2">
                    {t('reviewVersions', { n: r.versions.length })}
                  </summary>
                  <ol className="space-y-2 border-l-2 border-line pl-4">
                    {r.versions.map((v, i) => (
                      <li key={i}>
                        <span className="text-sm text-muted-strong">
                          {dateTime(v.at, lang)} · {t('starsOf', { n: v.rating })}
                        </span>
                        <span className="block break-words">{v.comment ?? '—'}</span>
                      </li>
                    ))}
                  </ol>
                </details>
              )}
              {open === r.id ? (
                <Decide r={r} onDone={() => setOpen(null)} />
              ) : (
                <Button
                  variant="secondary"
                  aria-label={`${t('reviewDecide')}: ${r.businessName}, ${t('starsOf', { n: r.rating })}`}
                  onClick={() => setOpen(r.id)}
                >
                  {t('reviewDecide')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      <More q={q} />
    </>
  );
}
