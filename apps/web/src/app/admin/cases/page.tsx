'use client';
import { COMPLAINT_STATUSES } from '@kramik/shared/values';
import { useState } from 'react';
import { PageTitle } from '@/components/admin/common';
import { CaseList } from '@/components/case';
import { useT } from '@/components/providers';
import { Check, Select } from '@/components/ui';

export default function CasesPage() {
  const { t } = useT();
  const [status, setStatus] = useState('WAITING');
  const [mine, setMine] = useState(false);
  const p = new URLSearchParams({ ...(status ? { status } : {}), ...(mine ? { mine: 'true' } : {}) });
  return (
    <>
      <PageTitle>{t('cases')}</PageTitle>
      <div className="mb-6 flex flex-wrap items-end gap-x-6 gap-y-3">
        <div className="w-56">
          <Select label={t('status')} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="WAITING">{t('casesWaiting')}</option>
            <option value="">{t('allStatuses')}</option>
            {COMPLAINT_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`case_${s}`)}
              </option>
            ))}
          </Select>
        </div>
        <Check
          label={t('casesMine')}
          checked={mine}
          onChange={(e) => setMine(e.target.checked)}
          className="min-h-12"
        />
      </div>
      <CaseList
        path={`/admin/cases?${p}`}
        queryKey={['admin-cases', status, mine]}
        href={(id) => `/admin/cases/${id}`}
        side="staff"
        empty={<p className="text-muted-strong">{t('casesNone')}</p>}
      />
    </>
  );
}
