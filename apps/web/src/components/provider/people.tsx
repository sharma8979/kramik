'use client';
import type { BranchSetupView } from '@kramik/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSave } from '@/lib/hooks';
import type { Key } from '@/lib/i18n';
import { useT } from '../providers';
import { Badge, Button, Field, Select } from '../ui';
import { FormError, text } from './common';

export function People({ b }: { b: BranchSetupView }) {
  const { t } = useT();
  const qc = useQueryClient();
  const [round, setRound] = useState(0);
  const owner = b.permissions.includes('business.manage');
  const refresh = () => {
    setRound((n) => n + 1);
    void qc.invalidateQueries({ queryKey: ['setup', b.id] });
  };
  const invite = useSave(refresh);
  const remove = useSave(refresh);
  const roles = [
    'receptionist',
    'professional',
    ...(owner ? ['branch_manager'] : []),
    ...(owner && b.clinical ? ['clinical_staff'] : []),
  ];
  const linked = new Set(b.members.map((m) => m.staffId));
  return (
    <div className="space-y-6">
      <p className="max-w-2xl text-muted-strong">{t('peopleNote')}</p>
      <ul className="divide-y divide-line border-y border-line">
        {b.members.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-3 py-4">
            <div className="mr-auto">
              <h3 className="font-medium">
                {m.name ?? m.phoneMasked} {m.you && <Badge tone="brand">{t('you')}</Badge>}{' '}
                {m.status === 'INVITED' && <Badge tone="warn">{t('invited')}</Badge>}
              </h3>
              <p className="text-sm text-muted-strong tabular-nums">
                {t(`role_${m.role}` as Key)}
                {m.name && `, ${m.phoneMasked}`}
              </p>
            </div>
            {!m.you && m.role !== 'owner' && (owner || roles.includes(m.role)) && (
              <Button
                variant="ghost"
                busy={remove.busy}
                onClick={() => remove.save(`/provider/memberships/${m.id}`, undefined, 'DELETE')}
              >
                {t('removeAccess')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      <FormError error={remove.error} />
      <form
        key={round}
        className="space-y-4 rounded-xl border border-line p-4 sm:p-5"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          invite.save('/provider/memberships', {
            businessId: b.businessId,
            branchId: b.id,
            phone: text(f, 'phone'),
            role: f.get('role'),
            staffId: text(f, 'staffId') || null,
          });
        }}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field
            name="phone"
            type="tel"
            prefix="+91"
            label={t('mobile')}
            required
            error={invite.fieldError('phone')}
          />
          <Select name="role" label={t('roleLabel')} error={invite.fieldError('role')}>
            {roles.map((r) => (
              <option key={r} value={r}>
                {t(`role_${r}` as Key)}
              </option>
            ))}
          </Select>
          <Select
            name="staffId"
            label={t('linkStaff')}
            hint={t('optional')}
            error={invite.fieldError('staffId')}
          >
            <option value="">{t('none')}</option>
            {b.resources
              .filter((r) => r.staffId && !linked.has(r.staffId))
              .map((r) => (
                <option key={r.id} value={r.staffId!}>
                  {r.name}
                </option>
              ))}
          </Select>
        </div>
        <p className="text-sm text-muted-strong">{t('inviteNote')}</p>
        <FormError error={invite.formError} />
        <Button type="submit" busy={invite.busy}>
          {t('invite')}
        </Button>
      </form>
    </div>
  );
}
