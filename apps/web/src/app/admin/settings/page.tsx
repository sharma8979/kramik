'use client';
import type { FlagsView, PlatformStaffRow } from '@kramik/shared';
import { PLATFORM_ROLES } from '@kramik/shared/values';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { Load, PageTitle, ReasonForm } from '@/components/admin/common';
import { FormError, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Badge, Button, Field, Section, Select } from '@/components/ui';
import { dateTime } from '@/lib/format';
import { useSave } from '@/lib/hooks';

function Switches() {
  const { t } = useT();
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Load<FlagsView> path="/admin/flags" queryKey={['admin-flags']}>
      {(f) => (
        <div className="space-y-6">
          <ul className="divide-y divide-line border-y border-line">
            {f.features.map((x) => (
              <li key={x.key} className="space-y-4 py-4">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="mr-auto max-w-xl">
                    <p className="font-medium">
                      {t(`feature_${x.key}`)}{' '}
                      <Badge tone={x.enabled ? 'ok' : 'neutral'}>{t(x.enabled ? 'on' : 'off')}</Badge>
                    </p>
                    <p className="text-sm text-muted-strong">{t(`featureNote_${x.key}`)}</p>
                    {x.simulated && <p className="text-sm text-warn-ink">{t('featureTest')}</p>}
                  </div>
                  {open !== x.key && (
                    <Button
                      variant="secondary"
                      aria-label={`${t(x.enabled ? 'turnOff' : 'turnOn')}: ${t(`feature_${x.key}`)}`}
                      onClick={() => setOpen(x.key)}
                    >
                      {t(x.enabled ? 'turnOff' : 'turnOn')}
                    </Button>
                  )}
                </div>
                {open === x.key && (
                  <ReasonForm
                    path={`/admin/flags/${x.key}`}
                    body={() => ({ enabled: !x.enabled })}
                    submit={t(x.enabled ? 'turnOff' : 'turnOn')}
                    refresh={[['admin-flags']]}
                    onClose={() => setOpen(null)}
                  />
                )}
              </li>
            ))}
          </ul>
          <div>
            <h3 className="font-medium">{t('proposals')}</h3>
            <p className="max-w-xl text-sm text-muted-strong">{t('proposalsNote')}</p>
            <ul className="mt-2 list-disc pl-5">
              {f.proposals.map((p) => (
                <li key={p}>{t(`proposal_${p}`)}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </Load>
  );
}
function Staff() {
  const { t, lang } = useT();
  const qc = useQueryClient();
  const form = useRef<HTMLFormElement>(null);
  const store = (rows: PlatformStaffRow[]) => qc.setQueryData(['admin-staff'], rows);
  const add = useSave<PlatformStaffRow[]>((rows) => {
    store(rows);
    form.current?.reset();
  });
  const remove = useSave<PlatformStaffRow[]>(store);
  const [sure, setSure] = useState<string | null>(null);
  const [reset, setReset] = useState<string | null>(null);
  return (
    <div className="space-y-6">
      <Load<PlatformStaffRow[]> path="/admin/staff" queryKey={['admin-staff']}>
        {(rows) => (
          <ul className="divide-y divide-line border-y border-line">
            {rows.map((m) => {
              const name = m.name ?? t('noName');
              return (
                <li key={m.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                  <div className="mr-auto">
                    <p className="font-medium">
                      {name} {m.me && <Badge tone="brand">{t('you')}</Badge>}
                    </p>
                    <p className="text-sm text-muted-strong">
                      {[
                        t(`role_${m.role}`),
                        m.phoneMasked,
                        dateTime(m.since, lang, 'date'),
                        t(m.secondStep ? 'stepIsOn' : 'stepIsOff'),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>
                  {m.secondStep && !m.me && reset !== m.id && (
                    <Button
                      variant="ghost"
                      aria-label={`${t('stepReset')}: ${name}`}
                      onClick={() => setReset(m.id)}
                    >
                      {t('stepReset')}
                    </Button>
                  )}
                  {sure === m.id ? (
                    <>
                      <Button
                        busy={remove.busy}
                        onClick={() => remove.save(`/admin/staff/${m.id}`, undefined, 'DELETE')}
                      >
                        {t('removeRoleSure')}
                      </Button>
                      <Button variant="ghost" onClick={() => setSure(null)}>
                        {t('cancel')}
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="ghost"
                      aria-label={`${t('removeRole')}: ${name}`}
                      onClick={() => setSure(m.id)}
                    >
                      {t('removeRole')}
                    </Button>
                  )}
                  {reset === m.id && (
                    <div className="w-full">
                      <ReasonForm
                        note={t('stepResetNote')}
                        path={`/admin/staff/${m.id}/second-step/reset`}
                        body={() => ({})}
                        submit={t('stepReset')}
                        refresh={[['admin-staff']]}
                        onClose={() => setReset(null)}
                      />
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Load>
      <FormError error={remove.error} />
      <form
        ref={form}
        className="max-w-xl space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          add.save('/admin/staff', { phone: text(f, 'phone'), role: text(f, 'role') });
        }}
      >
        <h3 className="font-medium">{t('addRole')}</h3>
        <Field
          name="phone"
          label={t('mobile')}
          hint={t('addRoleHint')}
          prefix="+91"
          type="tel"
          inputMode="numeric"
          required
          error={add.fieldError('phone')}
        />
        <Select name="role" label={t('role')} defaultValue="support_agent">
          {PLATFORM_ROLES.map((r) => (
            <option key={r} value={r}>
              {t(`role_${r}`)}
            </option>
          ))}
        </Select>
        <FormError error={add.formError} />
        <Button type="submit" busy={add.busy}>
          {t('addRole')}
        </Button>
      </form>
    </div>
  );
}
export default function SettingsPage() {
  const { t } = useT();
  return (
    <>
      <PageTitle>{t('platformSettings')}</PageTitle>
      <div className="space-y-10">
        <Section id="switches" title={t('switches')}>
          <Switches />
        </Section>
        <Section id="staff" title={t('platformStaff')} note={t('platformStaffNote')}>
          <Staff />
        </Section>
      </div>
    </>
  );
}
