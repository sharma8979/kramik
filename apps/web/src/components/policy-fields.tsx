'use client';
import type { PolicyRules } from '@kramik/shared';
import { BOOKING_MODES, ONLINE_PAYMENT } from '@kramik/shared/values';
import { num } from './provider/common';
import { useT } from './providers';
import { Check, Field, Select } from './ui';

/** The rules a branch may choose. Category editors add the rest with `CategoryOnlyFields`. */
export const readBranchRules = (f: FormData) => ({
  bookingModes: f.getAll('mode'),
  graceMinutes: num(f, 'graceMinutes'),
  bufferMinutes: num(f, 'bufferMinutes'),
  reminderMinutes: f.getAll('reminder').map(Number),
  cancellation: {
    freeUntilMinutesBefore: num(f, 'freeUntilMinutesBefore'),
    lateFeePercent: num(f, 'lateFeePercent'),
  },
  payment: { online: f.get('payOnline'), advancePercent: num(f, 'advancePercent') },
});
type FieldError = (k: string) => string | undefined;
export function PolicyFields({
  rules,
  limits,
  fieldError,
}: {
  rules: PolicyRules;
  limits?: PolicyRules;
  fieldError: FieldError;
}) {
  const { t } = useT();
  const max = limits?.cancellation ?? { freeUntilMinutesBefore: 2880, lateFeePercent: 100 };
  const n = (name: string, label: string, value: number, min: number, top: number) => (
    <Field
      name={name}
      label={label}
      type="number"
      min={min}
      max={top}
      required
      defaultValue={value}
      error={fieldError(name)}
    />
  );
  return (
    <>
      <fieldset>
        <legend className="text-sm font-medium">{t('bookingWay')}</legend>
        <div className="flex flex-wrap gap-x-6">
          {BOOKING_MODES.filter((m) => !limits || limits.bookingModes.includes(m)).map((m) => (
            <Check
              key={m}
              name="mode"
              value={m}
              label={t(`mode_${m}`)}
              defaultChecked={rules.bookingModes.includes(m)}
            />
          ))}
        </div>
        {fieldError('bookingModes') && <p className="text-sm text-bad-ink">{fieldError('bookingModes')}</p>}
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        {n('graceMinutes', t('grace'), rules.graceMinutes, 5, 10)}
        {n('bufferMinutes', t('buffer'), rules.bufferMinutes, 0, 60)}
        {n(
          'freeUntilMinutesBefore',
          t('freeCancel', { n: max.freeUntilMinutesBefore }),
          rules.cancellation.freeUntilMinutesBefore,
          0,
          max.freeUntilMinutesBefore,
        )}
        {n(
          'lateFeePercent',
          t('lateFee', { n: max.lateFeePercent }),
          rules.cancellation.lateFeePercent,
          0,
          max.lateFeePercent,
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          name="payOnline"
          label={t('payOnlineRule')}
          hint={t('payOnlineRuleHint')}
          defaultValue={rules.payment?.online ?? 'OFF'}
        >
          {ONLINE_PAYMENT.map((k) => (
            <option key={k} value={k}>
              {t(`payRule_${k}`)}
            </option>
          ))}
        </Select>
        {n('advancePercent', t('advancePercent'), rules.payment?.advancePercent ?? 100, 10, 100)}
      </div>
      <fieldset>
        <legend className="text-sm font-medium">{t('reminders')}</legend>
        <div className="flex flex-wrap gap-x-6">
          {([30, 15, 5] as const).map((m) => (
            <Check
              key={m}
              name="reminder"
              value={m}
              label={t('minutes', { n: m })}
              defaultChecked={rules.reminderMinutes.includes(m)}
            />
          ))}
        </div>
        {fieldError('reminderMinutes') && (
          <p className="text-sm text-bad-ink">{fieldError('reminderMinutes')}</p>
        )}
      </fieldset>
    </>
  );
}
export const readCategoryRules = (f: FormData) => ({
  ...readBranchRules(f),
  holdSeconds: num(f, 'holdSeconds'),
  automaticNoShow: f.has('automaticNoShow'),
  pin: {
    required: f.has('pinRequired'),
    digits: 6,
    ttlMinutes: num(f, 'ttlMinutes'),
    maxAttempts: num(f, 'maxAttempts'),
    cooldownMinutes: num(f, 'cooldownMinutes'),
  },
});
export function CategoryOnlyFields({ rules, fieldError }: { rules: PolicyRules; fieldError: FieldError }) {
  const { t } = useT();
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="holdSeconds"
          type="number"
          min={60}
          max={600}
          required
          label={t('holdSeconds')}
          defaultValue={rules.holdSeconds}
          error={fieldError('holdSeconds')}
        />
        <Field
          name="ttlMinutes"
          type="number"
          min={5}
          max={60}
          required
          label={t('pinTtl')}
          defaultValue={rules.pin.ttlMinutes}
          error={fieldError('ttlMinutes')}
        />
        <Field
          name="maxAttempts"
          type="number"
          min={3}
          max={10}
          required
          label={t('pinAttempts')}
          defaultValue={rules.pin.maxAttempts}
          error={fieldError('maxAttempts')}
        />
        <Field
          name="cooldownMinutes"
          type="number"
          min={1}
          max={60}
          required
          label={t('pinCooldown')}
          defaultValue={rules.pin.cooldownMinutes}
          error={fieldError('cooldownMinutes')}
        />
      </div>
      <div className="flex flex-wrap gap-x-6">
        <Check name="pinRequired" label={t('pinRequired')} defaultChecked={rules.pin.required} />
        <Check name="automaticNoShow" label={t('autoNoShow')} defaultChecked={rules.automaticNoShow} />
      </div>
    </>
  );
}
