'use client';
import type { BranchSetupView, WeeklyHours } from '@kramik/shared';
import { ACCESSIBILITY, AVAILABILITIES } from '@kramik/shared/values';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useState } from 'react';
import { PolicyFields, readBranchRules } from '@/components/policy-fields';
import {
  BranchFields,
  FormError,
  Gate,
  HoursEditor,
  readBranch,
  StatusBadge,
  useSetupSave,
} from '@/components/provider/common';
import { BranchNav } from '@/components/provider/branch-frame';
import { People } from '@/components/provider/people';
import { Services } from '@/components/provider/services';
import { Team } from '@/components/provider/team';
import { useT } from '@/components/providers';
import {
  Alert,
  Button,
  buttonClass,
  Check,
  Failure,
  Saved,
  Select,
  SideNav,
  Skeleton,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api';

const SECTIONS = ['details', 'hours', 'services', 'team', 'rules', 'people'] as const;
type Props = { b: BranchSetupView };

function Details({ b }: Props) {
  const { t } = useT();
  const { save, busy, saved, fieldError, formError } = useSetupSave(b.id);
  const locked = !(
    ['DRAFT', 'REJECTED', 'REVERIFY'].includes(b.businessStatus) ||
    (b.businessStatus === 'VERIFIED' && !b.active)
  );
  return (
    <form
      className="max-w-2xl space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const { contactPhone, ...reviewed } = readBranch(f);
        save(
          `/provider/branches/${b.id}`,
          {
            ...(locked ? {} : reviewed),
            contactPhone,
            availability: f.get('availability'),
            accessibility: f.getAll('accessibility'),
          },
          'PATCH',
        );
      }}
    >
      {locked && (
        <p className="text-muted-strong">
          {t(b.businessStatus === 'PENDING' ? 'underReviewNote' : 'lockedDetails')}
        </p>
      )}
      <BranchFields value={b.details} locked={locked} fieldError={fieldError} />
      <Select name="availability" label={t('availability')} defaultValue={b.availability}>
        {AVAILABILITIES.map((a) => (
          <option key={a} value={a}>
            {t(`avail_${a}`)}
          </option>
        ))}
      </Select>
      <fieldset>
        <legend className="text-sm font-medium">{t('access')}</legend>
        <div className="flex flex-wrap gap-x-6">
          {ACCESSIBILITY.map((a) => (
            <Check
              key={a}
              name="accessibility"
              value={a}
              label={t(`access_${a}`)}
              defaultChecked={b.accessibility.includes(a)}
            />
          ))}
        </div>
      </fieldset>
      <FormError error={formError} />
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" busy={busy}>
          {t('save')}
        </Button>
        <Saved show={saved} />
      </div>
    </form>
  );
}
function Hours({ b }: Props) {
  const { t } = useT();
  const { save, busy, saved, error } = useSetupSave(b.id);
  const [hours, setHours] = useState<WeeklyHours>(b.openingRules);
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        save(`/provider/branches/${b.id}`, { openingRules: hours }, 'PATCH');
      }}
    >
      <HoursEditor value={hours} onChange={setHours} />
      <FormError error={error} />
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" busy={busy}>
          {t('save')}
        </Button>
        <Saved show={saved} />
      </div>
    </form>
  );
}
function Rules({ b }: Props) {
  const { t } = useT();
  const { save, busy, saved, fieldError, formError } = useSetupSave(b.id);
  return (
    <form
      className="max-w-2xl space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        save(`/provider/branches/${b.id}/policy`, readBranchRules(new FormData(e.currentTarget)));
      }}
    >
      <p className="text-muted-strong">{t('rulesNote')}</p>
      <PolicyFields rules={b.policy.rules} limits={b.policyLimits} fieldError={fieldError} />
      <FormError error={formError} />
      <div className="flex flex-wrap items-center gap-4">
        <Button type="submit" busy={busy}>
          {t('save')}
        </Button>
        <Saved show={saved} />
      </div>
    </form>
  );
}
function Setup() {
  const { t } = useT();
  const { id, section } = useParams<{ id: string; section?: string[] }>();
  const at = SECTIONS.find((s) => s === section?.[0]) ?? 'details';
  const q = useQuery({
    queryKey: ['setup', id],
    queryFn: () => api<BranchSetupView>(`/provider/branches/${id}/setup`),
  });
  if (q.isError)
    return q.error instanceof ApiError && q.error.status === 403 ? (
      <Alert>{t('noAccess')}</Alert>
    ) : (
      <Failure error={q.error} retry={() => void q.refetch()} />
    );
  const b = q.data;
  if (!b) return <Skeleton rows={5} />;
  const Body = {
    details: Details,
    hours: Hours,
    services: Services,
    team: Team,
    rules: Rules,
    people: People,
  }[at];
  const owner = b.permissions.includes('business.manage');
  return (
    <>
      <Link
        href={owner ? `/provider/businesses/${b.businessId}` : '/provider'}
        className={buttonClass('ghost', '-ml-2 px-2')}
      >
        <ArrowLeft aria-hidden className="size-4" /> {b.businessName}
      </Link>
      <h1 className="mt-1 mb-4 text-3xl font-medium tracking-tight">
        {b.details.name} <StatusBadge status={b.businessStatus} />
      </h1>
      <BranchNav id={id} className="mb-6" />
      <div className="gap-10 md:flex">
        <SideNav
          label={t('setup')}
          items={SECTIONS.map((s) => ({
            href: `/provider/branches/${id}/${s}`,
            label: t(`tab_${s}`),
            current: s === at,
          }))}
        />
        <section aria-labelledby="section" className="mt-6 min-w-0 flex-1 md:mt-0">
          <h2 id="section" className="mb-5 text-xl font-medium">
            {t(`tab_${at}`)}
          </h2>
          <Body b={b} />
        </section>
      </div>
    </>
  );
}
export default function BranchSetupPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 md:py-14">
      <Gate next={`/provider/branches/${id}`}>
        <Setup />
      </Gate>
    </div>
  );
}
