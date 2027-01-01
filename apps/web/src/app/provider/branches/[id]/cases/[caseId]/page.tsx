'use client';
import type { ComplaintView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useRef } from 'react';
import { CaseStatus, CaseThread } from '@/components/case';
import { useT } from '@/components/providers';
import { BranchFrame } from '@/components/provider/branch-frame';
import { Alert, Button, buttonClass, Failure, Section, Skeleton, TextArea } from '@/components/ui';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';

function Case({ branchId }: { branchId: string }) {
  const { t, err } = useT();
  const { caseId } = useParams<{ caseId: string }>();
  const qc = useQueryClient();
  const key = ['shop-case', caseId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<ComplaintView>(`/provider/complaints/${caseId}`),
    refetchInterval: 30_000,
  });
  const form = useRef<HTMLFormElement>(null);
  const write = useSave<ComplaintView>((c) => {
    qc.setQueryData(key, c);
    void qc.invalidateQueries({ queryKey: ['shop-cases'] });
    form.current?.reset();
  });
  const c = q.data;
  if (!c)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={4} />;
  return (
    <div className="max-w-3xl space-y-8">
      <Link href={`/provider/branches/${branchId}/cases`} className={buttonClass('ghost', '-ml-3 px-3')}>
        <ArrowLeft aria-hidden className="size-4" /> {t('complaints')}
      </Link>
      <header className="space-y-2">
        <h2 className="text-2xl font-medium tracking-tight">{t(`caseAbout_${c.category}`)}</h2>
        <p className="flex flex-wrap items-center gap-3 text-muted-strong">
          {[c.reference, c.bookingReference].filter(Boolean).join(' · ')}
          <CaseStatus status={c.status} side="staff" />
        </p>
      </header>
      <CaseThread c={c} files={`/provider/complaints/${c.id}/files`} />
      {c.canWrite && (
        <Section id="answer" title={t('caseAnswer')} note={t('caseShopAnswerNote')}>
          <form
            ref={form}
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              write.save(`/provider/complaints/${c.id}/messages`, {
                message: String(new FormData(e.currentTarget).get('message')).trim(),
              });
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
        </Section>
      )}
    </div>
  );
}
export default function CasePage() {
  return <BranchFrame>{(b) => <Case branchId={b.id} />}</BranchFrame>;
}
