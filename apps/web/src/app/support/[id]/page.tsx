'use client';
import type { ComplaintView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef } from 'react';
import { CaseStatus, CaseThread } from '@/components/case';
import { useT } from '@/components/providers';
import { Alert, Button, Failure, Section, SignInPrompt, Skeleton, TextArea } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useSave } from '@/lib/hooks';

export default function CasePage() {
  const { t, lang, err } = useT();
  const { id } = useParams<{ id: string }>();
  const qc = useQueryClient();
  const key = ['case', id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<ComplaintView>(`/complaints/${id}`),
    refetchInterval: 30_000,
  });
  const form = useRef<HTMLFormElement>(null);
  const done = (c: ComplaintView) => {
    qc.setQueryData(key, c);
    void qc.invalidateQueries({ queryKey: ['cases'] });
    form.current?.reset();
  };
  const write = useSave<ComplaintView>(done);
  const upload = useSave<ComplaintView>(done);
  const c = q.data;
  if (!c)
    return (
      <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
        {!q.isError ? (
          <Skeleton rows={4} />
        ) : q.error instanceof ApiError && q.error.status === 401 ? (
          <SignInPrompt next={`/support/${id}`} />
        ) : (
          <Failure error={q.error} retry={() => void q.refetch()} />
        )}
      </div>
    );
  return (
    <div className="mx-auto max-w-2xl space-y-8 px-4 py-10 sm:px-6 md:py-14">
      <header>
        <p className="text-muted-strong">{[c.reference, c.businessName].filter(Boolean).join(' · ')}</p>
        <h1 className="mt-1 text-3xl font-medium tracking-tight">{t(`caseAbout_${c.category}`)}</h1>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <CaseStatus status={c.status} side="customer" />
          {c.bookingId && (
            <Link href={`/bookings/${c.bookingId}`} className="text-brand-dark underline underline-offset-4">
              {t('seeBooking')}
            </Link>
          )}
        </div>
      </header>
      <CaseThread c={c} files={`/complaints/${c.id}/files`} />
      {(c.canWrite || c.canAppeal) && (
        <Section
          id="answer"
          title={t(c.canAppeal ? 'caseAppeal' : 'caseAnswer')}
          note={
            c.canAppeal && c.appealUntil
              ? t('caseAppealNote', { date: dateTime(c.appealUntil, lang, 'date') })
              : undefined
          }
        >
          <form
            ref={form}
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              const message = String(new FormData(e.currentTarget).get('message')).trim();
              write.save(`/complaints/${c.id}/${c.canAppeal ? 'appeal' : 'messages'}`, { message });
            }}
          >
            <TextArea
              name="message"
              label={t('caseMessage')}
              rows={4}
              required
              minLength={2}
              maxLength={2000}
              error={write.fieldError('message')}
            />
            {write.formError && <Alert>{err(write.formError)}</Alert>}
            <Button type="submit" busy={write.busy}>
              {t('caseSend')}
            </Button>
          </form>
          {c.canWrite && (
            <div className="mt-6 space-y-2">
              <label className="block text-sm font-medium">
                {t('caseFile')}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,application/pdf"
                  className="mt-1.5 block min-h-11 w-full text-base font-normal"
                  disabled={upload.busy}
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (!file) return;
                    const body = new FormData();
                    body.set('file', file);
                    upload.save(`/complaints/${c.id}/files`, body);
                  }}
                />
              </label>
              <p className="text-sm text-muted-strong">{t('caseFileNote')}</p>
              {upload.error && <Alert>{upload.fieldError('file') ?? err(upload.error)}</Alert>}
            </div>
          )}
        </Section>
      )}
    </div>
  );
}
