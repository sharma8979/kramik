'use client';
import type { VerificationDetail } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { FormError, StatusBadge, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import {
  Badge,
  Button,
  buttonClass,
  Check,
  Failure,
  Section,
  Select,
  Skeleton,
  TextArea,
} from '@/components/ui';
import { api, download } from '@/lib/api';
import { dateTime, mapUrl } from '@/lib/format';
import { useSave } from '@/lib/hooks';

function Decision({ c }: { c: VerificationDetail }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [decision, setDecision] = useState<'APPROVE' | 'REJECT' | 'REQUEST_INFO'>('APPROVE');
  const { save, busy, fieldError, error, formError } = useSave<VerificationDetail>((out) => {
    qc.setQueryData(['case', c.id], out);
    void qc.invalidateQueries({ queryKey: ['verification'] });
  });
  const approve = decision === 'APPROVE';
  return (
    <form
      className="max-w-xl space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        save(
          `/admin/verification/${c.id}/decision`,
          approve
            ? {
                decision,
                identityChecked: f.has('identity'),
                addressChecked: f.has('address'),
                credentialChecked: f.has('credential'),
              }
            : { decision, reason: text(f, 'reason') },
        );
      }}
    >
      <Select
        label={t('decision')}
        value={decision}
        onChange={(e) => setDecision(e.target.value as typeof decision)}
      >
        {(['APPROVE', 'REQUEST_INFO', 'REJECT'] as const).map((d) => (
          <option key={d} value={d}>
            {t(d)}
          </option>
        ))}
      </Select>
      {approve ? (
        <div>
          <Check name="identity" required label={t('checkIdentity')} />
          <Check name="address" required label={t('checkAddress')} />
          {c.clinical && <Check name="credential" required label={t('checkCredential')} />}
        </div>
      ) : (
        <TextArea
          name="reason"
          label={t('reasonShown')}
          required
          minLength={10}
          maxLength={500}
          error={fieldError('reason')}
        />
      )}
      <FormError error={approve ? error : formError} />
      <Button type="submit" busy={busy}>
        {t('recordDecision')}
      </Button>
    </form>
  );
}
export default function CasePage() {
  const { t, lang } = useT();
  const { id } = useParams<{ id: string }>();
  const q = useQuery({
    queryKey: ['case', id],
    queryFn: () => api<VerificationDetail>(`/admin/verification/${id}`),
  });
  const [failed, setFailed] = useState<unknown>(null);
  if (q.isError) return <Failure error={q.error} retry={() => void q.refetch()} />;
  const c = q.data;
  if (!c) return <Skeleton rows={5} />;
  const b = c.business;
  return (
    <div className="space-y-8">
      <div>
        <Link href="/admin/verification" className={buttonClass('ghost', '-ml-2 px-2')}>
          <ArrowLeft aria-hidden className="size-4" /> {t('verification')}
        </Link>
        <h1 className="mt-1 text-3xl font-medium tracking-tight">
          {b.name} <StatusBadge status={c.status} />
        </h1>
        <p className="mt-2 text-muted-strong">
          {(lang === 'hi' && b.category.nameHi) || b.category.name}. {t('owner')}: {c.ownerName ?? '–'},{' '}
          <span className="tabular-nums">{c.ownerPhone}</span>
          {c.submittedAt && `. ${t('submittedOn', { date: dateTime(c.submittedAt, lang) })}`}
        </p>
        {b.description && <p className="mt-4 max-w-2xl">{b.description}</p>}
        {c.reason && (
          <p className="mt-4 rounded-lg bg-warn-soft px-4 py-3 text-warn-ink">
            {t('reason')}: {c.reason}
          </p>
        )}
      </div>
      <Section id="documents" title={t('documents')} note={t('docsAudited')}>
        <ul className="divide-y divide-line border-y border-line">
          {b.evidence.map((e) => (
            <li key={e.id} className="flex flex-wrap items-center gap-3 py-3">
              <p className="mr-auto">
                {t(`kind_${e.kind}`)}{' '}
                <span className="text-sm text-muted-strong">{dateTime(e.createdAt, lang, 'date')}</span>
              </p>
              <Button
                variant="secondary"
                aria-label={`${t('download')}: ${t(`kind_${e.kind}`)}`}
                onClick={() => {
                  setFailed(null);
                  download(
                    `/admin/evidence/${e.id}`,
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
      </Section>
      <Section id="branches" title={t('branches')}>
        <ul className="divide-y divide-line border-y border-line">
          {c.branches.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-3 py-4">
              <div className="mr-auto min-w-0">
                <h3 className="font-medium">
                  {x.name} {!x.active && <Badge tone="warn">{t('newBranch')}</Badge>}
                </h3>
                <p className="text-muted-strong">
                  {x.addressLine}, {x.locality}, {x.city} {x.pinCode}
                </p>
                <p className="text-sm text-muted-strong tabular-nums">
                  {x.contactPhone && `${x.contactPhone}, `}
                  {t('servicesCount', { n: x.serviceCount })}
                </p>
              </div>
              <a
                className={buttonClass('secondary')}
                target="_blank"
                rel="noopener noreferrer"
                href={mapUrl(x.lat, x.lng)}
              >
                {t('openMap')}
              </a>
            </li>
          ))}
        </ul>
      </Section>
      <Section id="dups" title={t('duplicates')} note={t('duplicatesNote')}>
        {!c.possibleDuplicates.length ? (
          <p>{t('noDuplicates')}</p>
        ) : (
          <ul className="space-y-2">
            {c.possibleDuplicates.map((d) => (
              <li key={d.id}>
                {d.name}, {d.locality},{' '}
                <span className="tabular-nums">{t('metres', { n: d.distanceM })}</span>{' '}
                <StatusBadge status={d.status} />
              </li>
            ))}
          </ul>
        )}
      </Section>
      {c.status === 'PENDING' && (
        <Section id="decision" title={t('decision')}>
          <Decision c={c} />
        </Section>
      )}
    </div>
  );
}
