'use client';
import type { ProviderBusinessView } from '@kramik/shared';
import { EVIDENCE_KINDS } from '@kramik/shared/values';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Circle } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { Photo } from '@/components/listing';
import { FormError, Gate, StatusBadge, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import {
  Badge,
  Button,
  buttonClass,
  Failure,
  Field,
  Saved,
  Section,
  Select,
  TextArea,
} from '@/components/ui';
import { Skeleton } from '@/components/ui';
import { api, download } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useSave } from '@/lib/hooks';

const FILES = 'image/jpeg,image/png,image/webp';
function useBusinessSave(id: string, after?: () => void) {
  const qc = useQueryClient();
  return useSave<ProviderBusinessView>((out) => {
    qc.setQueryData(['provider-business', id], out);
    void qc.invalidateQueries({ queryKey: ['provider-businesses'] });
    after?.();
  });
}
type Props = { b: ProviderBusinessView };
function Steps({ b }: Props) {
  const { t } = useT();
  const { save, busy, error } = useBusinessSave(b.id);
  const branch = (b.status === 'VERIFIED' && b.branches.find((x) => !x.active)) || b.branches[0];
  const at = (s: string) => `/provider/branches/${branch?.id}/${s}`;
  const links: Record<string, string> = {
    DESCRIPTION: '#details',
    HOURS: at('hours'),
    SERVICE: at('services'),
    TEAM: at('team'),
    SCHEDULE: at('team'),
  };
  const pending = b.status === 'VERIFIED' && b.branches.every((x) => x.active);
  if (b.status === 'SUSPENDED')
    return <p className="rounded-lg bg-warn-soft px-4 py-3 text-warn-ink">{t('suspendedNote')}</p>;
  if (b.underReview)
    return <p className="rounded-lg bg-brand-soft px-4 py-3 text-brand-dark">{t('underReviewNote')}</p>;
  if (pending) return null;
  return (
    <section aria-labelledby="steps">
      {b.reviewReason && (
        <div className="mb-6 rounded-lg bg-warn-soft px-4 py-3 text-warn-ink">
          <p className="font-medium">{t('reviewerSaid')}</p>
          <p>{b.reviewReason}</p>
        </div>
      )}
      <h2 id="steps" className="text-xl font-medium">
        {t('stepsTitle')}
      </h2>
      <ul className="mt-3 divide-y divide-line border-y border-line">
        {b.checklist.map((c) => (
          <li key={c.key}>
            <Link
              href={links[c.key] ?? '#documents'}
              className="flex min-h-12 items-center gap-3 py-2 hover:text-brand-dark"
            >
              {c.done ? (
                <CheckCircle2 aria-hidden className="size-5 text-ok-ink" />
              ) : (
                <Circle aria-hidden className="size-5 text-muted" />
              )}
              <span className="mr-auto">{t(`check_${c.key}`)}</span>
              <span className="text-sm text-muted-strong">{t(c.done ? 'done' : 'toDo')}</span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="mt-5 space-y-3">
        <FormError error={error} />
        <Button
          busy={busy}
          disabled={!b.canSubmit}
          onClick={() => save(`/provider/businesses/${b.id}/submit`)}
        >
          {t('submitReview')}
        </Button>
      </div>
    </section>
  );
}
function Details({ b }: Props) {
  const { t } = useT();
  const { save, busy, saved, fieldError, formError } = useBusinessSave(b.id);
  const again = useBusinessSave(b.id);
  const locked = !['DRAFT', 'REJECTED', 'REVERIFY'].includes(b.status);
  return (
    <>
      <form
        className="max-w-2xl space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          save(
            `/provider/businesses/${b.id}`,
            { ...(locked ? {} : { name: text(f, 'name') }), description: text(f, 'description') || null },
            'PATCH',
          );
        }}
      >
        <Field
          name="name"
          label={t('businessName')}
          required
          maxLength={100}
          disabled={locked}
          defaultValue={b.name}
          error={fieldError('name')}
        />
        <TextArea
          name="description"
          label={t('description')}
          maxLength={600}
          defaultValue={b.description ?? ''}
          error={fieldError('description')}
        />
        <FormError error={formError} />
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" variant="secondary" busy={busy}>
            {t('save')}
          </Button>
          <Saved show={saved} />
        </div>
      </form>
      {b.status === 'VERIFIED' && !b.underReview && (
        <div className="mt-6 space-y-3 border-t border-line pt-5">
          <p className="text-muted-strong">{t('lockedDetails')}</p>
          <FormError error={again.error} />
          <Button
            variant="ghost"
            className="px-2"
            busy={again.busy}
            onClick={() => confirm(t('reverifyWarn')) && again.save(`/provider/businesses/${b.id}/reverify`)}
          >
            {t('reverify')}
          </Button>
        </div>
      )}
    </>
  );
}
function Documents({ b }: Props) {
  const { t, lang } = useT();
  const [round, setRound] = useState(0);
  const [failed, setFailed] = useState<unknown>(null);
  const { save, busy, fieldError, formError } = useBusinessSave(b.id, () => setRound((n) => n + 1));
  const kinds = EVIDENCE_KINDS.filter(
    (k) => k !== 'PROFESSIONAL_REGISTRATION' || b.checklist.some((c) => c.key === k),
  );
  const open = !b.underReview && b.status !== 'SUSPENDED';
  return (
    <div className="space-y-5">
      <ul className="divide-y divide-line border-y border-line empty:hidden">
        {b.evidence.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-3 py-3">
            <p className="mr-auto">
              {t(`kind_${e.kind}`)}{' '}
              <span className="text-sm text-muted-strong">{dateTime(e.createdAt, lang, 'date')}</span>
            </p>
            <Button
              variant="ghost"
              onClick={() => {
                setFailed(null);
                download(
                  `/provider/evidence/${e.id}`,
                  `${e.kind.toLowerCase()}.${e.mimeType.split('/')[1]}`,
                ).catch(setFailed);
              }}
            >
              {t('download')}
            </Button>
          </li>
        ))}
      </ul>
      <FormError error={failed} />
      {open && (
        <form
          key={round}
          className="grid items-start gap-4 sm:grid-cols-2"
          onSubmit={(e) => {
            e.preventDefault();
            save(`/provider/businesses/${b.id}/evidence`, new FormData(e.currentTarget));
          }}
        >
          <Select name="kind" label={t('documentKind')} error={fieldError('kind')}>
            {kinds.map((k) => (
              <option key={k} value={k}>
                {t(`kind_${k}`)}
              </option>
            ))}
          </Select>
          <Field
            name="file"
            type="file"
            label={t('file')}
            required
            accept={`${FILES},application/pdf`}
            error={fieldError('file')}
          />
          <div className="space-y-3 sm:col-span-2">
            <FormError error={formError} />
            <Button type="submit" variant="secondary" busy={busy}>
              {t('upload')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
function Photos({ b }: Props) {
  const { t } = useT();
  const [round, setRound] = useState(0);
  const { save, busy, fieldError, formError } = useBusinessSave(b.id, () => setRound((n) => n + 1));
  return (
    <div className="space-y-5">
      <ul className="flex flex-wrap gap-4 empty:hidden">
        {b.photos.map((p) => (
          <li key={p.id} className="w-44">
            <Photo
              id={p.id}
              base="/provider/photos"
              alt={p.alt}
              icon={b.category.icon}
              className="h-32 w-full"
            />
            <Button
              variant="ghost"
              className="mt-1 px-2"
              disabled={busy}
              aria-label={`${t('remove')}: ${p.alt}`}
              onClick={() => save(`/provider/photos/${p.id}`, undefined, 'DELETE')}
            >
              {t('remove')}
            </Button>
          </li>
        ))}
      </ul>
      <form
        key={round}
        className="grid items-start gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          save(`/provider/businesses/${b.id}/photos`, new FormData(e.currentTarget));
        }}
      >
        <Field name="alt" label={t('photoAlt')} required maxLength={120} error={fieldError('alt')} />
        <Field name="file" type="file" label={t('file')} required accept={FILES} error={fieldError('file')} />
        <div className="space-y-3 sm:col-span-2">
          <FormError error={formError} />
          <Button type="submit" variant="secondary" busy={busy}>
            {t('upload')}
          </Button>
        </div>
      </form>
    </div>
  );
}
function Business() {
  const { t } = useT();
  const { id } = useParams<{ id: string }>();
  const q = useQuery({
    queryKey: ['provider-business', id],
    queryFn: () => api<ProviderBusinessView>(`/provider/businesses/${id}`),
    refetchOnMount: 'always',
  });
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  const b = q.data;
  if (!b) return <Skeleton rows={5} />;
  return (
    <div className="space-y-10">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h1 className="text-3xl font-medium tracking-tight">{b.name}</h1>
        <StatusBadge status={b.status} />
        {b.status === 'VERIFIED' && (
          <Link className={buttonClass('ghost', 'px-2 text-brand-dark')} href={`/businesses/${b.id}`}>
            {t('viewListing')}
          </Link>
        )}
      </header>
      <Steps b={b} />
      <Section id="branches" title={t('branches')}>
        <ul className="divide-y divide-line border-y border-line">
          {b.branches.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-3 py-4">
              <h3 className="mr-auto font-medium">
                {x.name}, <span className="font-normal text-muted-strong">{x.locality}</span>{' '}
                {!x.active && <Badge tone="warn">{t('waitingReview')}</Badge>}
              </h3>
              {b.status === 'VERIFIED' && x.active && (
                <Link
                  href={`/provider/branches/${x.id}/queue`}
                  className={buttonClass()}
                  aria-label={`${t('openQueue')}: ${x.name}`}
                >
                  {t('openQueue')}
                </Link>
              )}
              <Link
                href={`/provider/branches/${x.id}`}
                className={buttonClass('secondary')}
                aria-label={`${t('setup')}: ${x.name}`}
              >
                {t('setup')}
              </Link>
            </li>
          ))}
        </ul>
        {!['PENDING', 'SUSPENDED'].includes(b.status) && (
          <Link href={`/provider/new?business=${b.id}`} className={buttonClass('ghost', 'mt-3 px-2')}>
            {t('addBranch')}
          </Link>
        )}
      </Section>
      <Section id="documents" title={t('documents')} note={t('documentsNote')}>
        <Documents b={b} />
      </Section>
      <Section id="photos" title={t('photos')} note={t('photosNote')}>
        <Photos b={b} />
      </Section>
      <Section id="details" title={t('tab_details')}>
        <Details b={b} />
      </Section>
    </div>
  );
}
export default function BusinessSetupPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 md:py-14">
      <Gate next={`/provider/businesses/${id}`}>
        <Business />
      </Gate>
    </div>
  );
}
