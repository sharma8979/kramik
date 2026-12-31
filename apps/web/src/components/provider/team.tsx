'use client';
import type { BranchSetupView, WeeklyHours } from '@kramik/shared';
import { useState } from 'react';
import { dateTime, indiaTime, todayInIndia } from '@/lib/format';
import type { Key } from '@/lib/i18n';
import { useT } from '../providers';
import { Badge, Button, Check, Field, Section, Select } from '../ui';
import { FormError, HoursEditor, num, text, useSetupSave } from './common';

type Resource = BranchSetupView['resources'][number];
const box = 'space-y-4 rounded-xl border border-line p-4 sm:p-5';
function ResourceForm({
  b,
  r,
  staff,
  done,
}: {
  b: BranchSetupView;
  r?: Resource;
  staff: boolean;
  done: () => void;
}) {
  const { t } = useT();
  const { save, busy, fieldError, formError } = useSetupSave(b.id, done);
  return (
    <form
      className={box}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const serviceIds = f.getAll('serviceIds');
        const body = staff
          ? { displayName: text(f, 'name'), specialty: text(f, 'specialty') || null, serviceIds }
          : { name: text(f, 'name'), serviceIds };
        if (r) save(staff ? `/provider/staff/${r.staffId}` : `/provider/resources/${r.id}`, body, 'PATCH');
        else
          save(staff ? '/provider/staff' : '/provider/resources', {
            branchId: b.id,
            ...body,
            ...(staff ? {} : { type: f.get('type') }),
          });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="name"
          label={t(staff ? 'personName' : 'resourceName')}
          required
          maxLength={60}
          defaultValue={r?.name}
          error={fieldError(staff ? 'displayName' : 'name')}
        />
        {staff && (
          <Field
            name="specialty"
            label={t('specialty')}
            hint={t('optional')}
            maxLength={80}
            defaultValue={r?.specialty ?? ''}
            error={fieldError('specialty')}
          />
        )}
        {!staff && !r && (
          <Select name="type" label={t('type')}>
            {(['CHAIR', 'ROOM', 'EQUIPMENT', 'BAY'] as const).map((x) => (
              <option key={x} value={x}>
                {t(`res_${x}`)}
              </option>
            ))}
          </Select>
        )}
      </div>
      <fieldset>
        <legend className="text-sm font-medium">{t('offers')}</legend>
        {b.services.length ? (
          <div className="flex flex-wrap gap-x-6">
            {b.services.map((s) => (
              <Check
                key={s.id}
                name="serviceIds"
                value={s.id}
                label={s.name}
                defaultChecked={r ? r.serviceIds.includes(s.id) : true}
              />
            ))}
          </div>
        ) : (
          <p className="mt-1 text-muted-strong">{t('noServices')}</p>
        )}
      </fieldset>
      <FormError error={formError} />
      <div className="flex gap-3">
        <Button type="submit" busy={busy}>
          {t(r ? 'save' : staff ? 'addPerson' : 'addResource')}
        </Button>
        <Button variant="ghost" onClick={done}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
function ScheduleForm({ b, r, done }: { b: BranchSetupView; r: Resource; done: () => void }) {
  const { t } = useT();
  const { save, busy, fieldError, formError } = useSetupSave(b.id, done);
  const [hours, setHours] = useState<WeeklyHours>(b.openingRules);
  return (
    <form
      className={box}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        save('/provider/shifts', { resourceId: r.id, from: text(f, 'from'), weeks: num(f, 'weeks'), hours });
      }}
    >
      <h4 className="font-medium">
        {t('schedule')}: {r.name}
      </h4>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="from"
          type="date"
          label={t('startFrom')}
          required
          min={todayInIndia()}
          defaultValue={todayInIndia()}
          error={fieldError('from')}
        />
        <Select name="weeks" label={t('weeks')} defaultValue="4">
          {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </Select>
      </div>
      <HoursEditor value={hours} onChange={setHours} />
      <p className="text-sm text-muted-strong">{t('scheduleNote')}</p>
      <FormError error={formError} />
      <div className="flex gap-3">
        <Button type="submit" busy={busy}>
          {t('save')}
        </Button>
        <Button variant="ghost" onClick={done}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
function TimeOff({ b }: { b: BranchSetupView }) {
  const { t, lang } = useT();
  const [round, setRound] = useState(0);
  const { save, busy, fieldError, formError } = useSetupSave(b.id, () => setRound((n) => n + 1));
  const min = `${todayInIndia()}T00:00`;
  return (
    <div className="space-y-5">
      {!b.exceptions.length ? (
        <p className="text-muted-strong">{t('noTimeOff')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {b.exceptions.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center gap-3 py-3">
              <p className="mr-auto min-w-0">
                <span className="font-medium">{t(`ex_${x.type}` as Key)}</span>,{' '}
                {b.resources.find((r) => r.id === x.resourceId)?.name ?? t('wholeBranch')}
                <br />
                <span className="text-sm text-muted-strong tabular-nums">
                  {dateTime(x.startAt, lang)} – {dateTime(x.endAt, lang)}
                  {x.reason && `, ${x.reason}`}
                </span>
              </p>
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => save(`/provider/availability-exceptions/${x.id}`, undefined, 'DELETE')}
              >
                {t('remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <form
        key={round}
        className={box}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          save('/provider/availability-exceptions', {
            branchId: b.id,
            resourceId: text(f, 'who') || null,
            type: f.get('type'),
            startAt: indiaTime(text(f, 'startAt')),
            endAt: indiaTime(text(f, 'endAt')),
            reason: text(f, 'reason') || null,
          });
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <Select name="type" label={t('type')}>
            {(['LEAVE', 'BREAK', 'HOLIDAY', 'CLOSURE', 'BLOCKED'] as const).map((x) => (
              <option key={x} value={x}>
                {t(`ex_${x}`)}
              </option>
            ))}
          </Select>
          <Select name="who" label={t('whoFor')}>
            <option value="">{t('wholeBranch')}</option>
            {b.resources.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </Select>
          <Field
            name="startAt"
            type="datetime-local"
            min={min}
            label={t('starts')}
            required
            error={fieldError('startAt')}
          />
          <Field
            name="endAt"
            type="datetime-local"
            min={min}
            label={t('ends')}
            required
            error={fieldError('endAt')}
          />
        </div>
        <Field
          name="reason"
          label={t('reason')}
          hint={t('optional')}
          maxLength={200}
          error={fieldError('reason')}
        />
        <FormError error={formError} />
        <Button type="submit" busy={busy}>
          {t('add')}
        </Button>
      </form>
    </div>
  );
}
export function Team({ b }: { b: BranchSetupView }) {
  const { t, lang } = useT();
  const [open, setOpen] = useState<string | null>(null);
  const { save, busy, error } = useSetupSave(b.id);
  const close = () => setOpen(null);
  return (
    <div className="space-y-10">
      <div className="space-y-5">
        {!b.resources.length && <p className="text-muted-strong">{t('noTeam')}</p>}
        <ul className="divide-y divide-line border-y border-line empty:hidden">
          {b.resources.map((r) => {
            const paused = r.status === 'PAUSED';
            const named = (k: Key) => ({ 'aria-label': `${t(k)}: ${r.name}`, children: t(k) });
            return (
              <li key={r.id} className="space-y-4 py-4">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="mr-auto min-w-0">
                    <h3 className="font-medium">
                      {r.name} {!r.staffId && <Badge>{t(`res_${r.type}`)}</Badge>}{' '}
                      {paused && <Badge tone="warn">{t('paused')}</Badge>}
                    </h3>
                    <p className="text-sm text-muted-strong">
                      {r.specialty && `${r.specialty}, `}
                      {r.scheduledUntil
                        ? t('scheduledUntil', { date: dateTime(r.scheduledUntil, lang, 'date') })
                        : t('notScheduled')}
                    </p>
                  </div>
                  <Button variant="secondary" {...named('setHours')} onClick={() => setOpen(`h${r.id}`)} />
                  <Button variant="ghost" className="px-2" {...named('edit')} onClick={() => setOpen(r.id)} />
                  <Button
                    variant="ghost"
                    className="px-2"
                    disabled={busy}
                    {...named(paused ? 'resume' : 'pause')}
                    onClick={() =>
                      save(
                        r.staffId ? `/provider/staff/${r.staffId}` : `/provider/resources/${r.id}`,
                        { status: paused ? 'ACTIVE' : 'PAUSED' },
                        'PATCH',
                      )
                    }
                  />
                </div>
                {open === r.id && <ResourceForm b={b} r={r} staff={!!r.staffId} done={close} />}
                {open === `h${r.id}` && <ScheduleForm b={b} r={r} done={close} />}
              </li>
            );
          })}
        </ul>
        <FormError error={error} />
        {open === 'staff' || open === 'resource' ? (
          <ResourceForm key={open} b={b} staff={open === 'staff'} done={close} />
        ) : (
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => setOpen('staff')}>{t('addPerson')}</Button>
            <Button variant="secondary" onClick={() => setOpen('resource')}>
              {t('addResource')}
            </Button>
          </div>
        )}
      </div>
      <Section id="time-off" title={t('timeOff')}>
        <TimeOff b={b} />
      </Section>
    </div>
  );
}
