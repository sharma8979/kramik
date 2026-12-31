'use client';
import type { BranchSetupView, Pricing, ServiceView } from '@kramik/shared';
import { RESOURCE_TYPES } from '@kramik/shared/values';
import { useState } from 'react';
import { paise, priceText } from '@/lib/format';
import { useT } from '../providers';
import { Badge, Button, Check, Field, Select, TextArea } from '../ui';
import { FormError, num, text, useSetupSave } from './common';

const rupees = (minor: number) => String(minor / 100);
function ServiceForm({
  branchId,
  service,
  done,
}: {
  branchId: string;
  service?: ServiceView;
  done: () => void;
}) {
  const { t } = useT();
  const { save, busy, fieldError, formError } = useSetupSave(branchId, done);
  const [mode, setMode] = useState<Pricing['mode']>(service?.pricing.mode ?? 'FIXED');
  const p = service?.pricing;
  const price = (name: string, label: string, value?: number) => (
    <Field
      name={name}
      label={label}
      type="number"
      min="0"
      step="0.01"
      inputMode="decimal"
      required
      defaultValue={value === undefined ? '' : rupees(value)}
      error={fieldError(`${name}Minor`)}
    />
  );
  return (
    <form
      className="space-y-4 rounded-xl border border-line p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const base = {
          name: text(f, 'name'),
          nameHi: text(f, 'nameHi') || null,
          description: text(f, 'description') || null,
        };
        const terms = {
          pricing:
            mode === 'FIXED'
              ? { mode, priceMinor: paise(f.get('price')) }
              : mode === 'RANGE'
                ? { mode, minPriceMinor: paise(f.get('minPrice')), maxPriceMinor: paise(f.get('maxPrice')) }
                : { mode },
          durationMin: num(f, 'durationMin'),
          durationLowMin: num(f, 'durationLowMin'),
          durationHighMin: num(f, 'durationHighMin'),
          requiredResourceTypes: f.getAll('needs'),
        };
        // A new version is only right when the price, time or needs really changed.
        const same =
          service &&
          JSON.stringify(terms) ===
            JSON.stringify({
              pricing: service.pricing,
              durationMin: service.durationMin,
              durationLowMin: service.durationLowMin,
              durationHighMin: service.durationHighMin,
              requiredResourceTypes: RESOURCE_TYPES.filter((r) => service.requiredResourceTypes.includes(r)),
            });
        if (service) save(`/provider/services/${service.id}`, same ? base : { ...base, terms }, 'PATCH');
        else save('/provider/services', { branchId, ...base, terms });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="name"
          label={t('serviceName')}
          required
          maxLength={80}
          defaultValue={service?.name}
          error={fieldError('name')}
        />
        <Field
          name="nameHi"
          label={t('serviceNameHi')}
          hint={t('optional')}
          maxLength={80}
          lang="hi"
          defaultValue={service?.nameHi ?? ''}
          error={fieldError('nameHi')}
        />
      </div>
      <TextArea
        name="description"
        label={t('description')}
        hint={t('optional')}
        rows={2}
        maxLength={400}
        defaultValue={service?.description ?? ''}
        error={fieldError('description')}
      />
      <div className="grid gap-4 sm:grid-cols-3">
        <Select
          label={t('priceType')}
          value={mode}
          onChange={(e) => setMode(e.target.value as Pricing['mode'])}
        >
          {(['FIXED', 'RANGE', 'QUOTE'] as const).map((m) => (
            <option key={m} value={m}>
              {t(`price_${m}`)}
            </option>
          ))}
        </Select>
        {mode === 'FIXED' && price('price', t('price'), p?.mode === 'FIXED' ? p.priceMinor : undefined)}
        {mode === 'RANGE' &&
          price('minPrice', t('priceLow'), p?.mode === 'RANGE' ? p.minPriceMinor : undefined)}
        {mode === 'RANGE' &&
          price('maxPrice', t('priceHigh'), p?.mode === 'RANGE' ? p.maxPriceMinor : undefined)}
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {(
          [
            ['durationMin', 'usualTime', 30],
            ['durationLowMin', 'shortest', 20],
            ['durationHighMin', 'longest', 45],
          ] as const
        ).map(([k, l, d]) => (
          <Field
            key={k}
            name={k}
            label={t(l)}
            type="number"
            min="5"
            max="600"
            required
            defaultValue={service?.[k] ?? d}
            error={fieldError(k)}
          />
        ))}
      </div>
      <fieldset>
        <legend className="text-sm font-medium">{t('needs')}</legend>
        <div className="flex flex-wrap gap-x-6">
          {RESOURCE_TYPES.map((r) => (
            <Check
              key={r}
              name="needs"
              value={r}
              label={t(`res_${r}`)}
              defaultChecked={service ? service.requiredResourceTypes.includes(r) : r === 'STAFF'}
            />
          ))}
        </div>
        {fieldError('requiredResourceTypes') && (
          <p className="text-sm text-bad-ink">{fieldError('requiredResourceTypes')}</p>
        )}
      </fieldset>
      {service && <p className="text-sm text-muted-strong">{t('versionNote')}</p>}
      <FormError error={formError} />
      <div className="flex gap-3">
        <Button type="submit" busy={busy}>
          {t(service ? 'save' : 'addService')}
        </Button>
        <Button variant="ghost" onClick={done}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
export function Services({ b }: { b: BranchSetupView }) {
  const { t } = useT();
  const [editing, setEditing] = useState<string | null>(null);
  const { save, busy, error } = useSetupSave(b.id);
  const close = () => setEditing(null);
  return (
    <div className="space-y-5">
      {!b.services.length && editing !== 'new' && <p className="text-muted-strong">{t('noServices')}</p>}
      {b.services.length > 0 && (
        <ul className="divide-y divide-line border-y border-line">
          {b.services.map((s) => (
            <li key={s.id} className="py-4">
              {editing === s.id ? (
                <ServiceForm branchId={b.id} service={s} done={close} />
              ) : (
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <div className="mr-auto min-w-0">
                    <h3 className="font-medium">
                      {s.name} {s.status === 'PAUSED' && <Badge tone="warn">{t('paused')}</Badge>}
                    </h3>
                    <p className="text-muted-strong tabular-nums">
                      {priceText(s.pricing, t)} · {t('minutes', { n: s.durationMin })}
                    </p>
                  </div>
                  <Button
                    variant="secondary"
                    aria-label={`${t('edit')}: ${s.name}`}
                    onClick={() => setEditing(s.id)}
                  >
                    {t('edit')}
                  </Button>
                  <Button
                    variant="ghost"
                    className="px-2"
                    disabled={busy}
                    aria-label={`${t(s.status === 'PAUSED' ? 'resume' : 'pause')}: ${s.name}`}
                    onClick={() =>
                      save(
                        `/provider/services/${s.id}`,
                        { status: s.status === 'PAUSED' ? 'ACTIVE' : 'PAUSED' },
                        'PATCH',
                      )
                    }
                  >
                    {t(s.status === 'PAUSED' ? 'resume' : 'pause')}
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      <FormError error={error} />
      {editing === 'new' ? (
        <ServiceForm branchId={b.id} done={close} />
      ) : (
        <Button onClick={() => setEditing('new')}>{t('addService')}</Button>
      )}
    </div>
  );
}
