'use client';
import type { ReliabilityView } from '@kramik/shared';
import { useT } from './providers';
import { Section } from './ui';

/** Only rates that rest on enough visits. With too few, the page says so instead of showing a lucky 100%. */
export function Reliability({ r, id }: { r: ReliabilityView; id: string }) {
  const { t } = useT();
  const known = (['onTime', 'withinEstimate', 'completed'] as const).filter((k) => r[k].value !== null);
  return (
    <Section id={id} title={t('reliability')} note={t('reliabilityNote', { days: r.days })}>
      {known.length ? (
        <dl className="grid gap-6 sm:grid-cols-3">
          {known.map((k) => (
            <div key={k} className="flex flex-col">
              <dt className="order-2">{t(`rel_say_${k}`)}</dt>
              <dd className="text-3xl font-medium tracking-tight">{r[k].value}%</dd>
              <dd className="order-3 text-sm text-muted-strong tabular-nums">
                {t('basedOn', { n: r[k].n })}
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-muted-strong">{t('reliabilityNone', { min: r.minSample })}</p>
      )}
    </Section>
  );
}
