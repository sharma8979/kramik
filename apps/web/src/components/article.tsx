'use client';
import type { ReactNode } from 'react';
import type { Key } from '@/lib/i18n';
import { useT } from './providers';

/** A page that is only read. Each part is a pair of texts: `key` for the heading and `keyb` for the words below it. */
export function Article({
  title,
  lead,
  parts,
  note,
  children,
}: {
  title: Key;
  lead: Key;
  parts: readonly Key[];
  /** Shown first, for example that a text still needs a lawyer. */
  note?: Key;
  children?: ReactNode;
}) {
  const { t } = useT();
  return (
    <article className="mx-auto max-w-2xl px-4 py-10 sm:px-6 md:py-16">
      <h1 className="text-4xl font-medium tracking-tight">{t(title)}</h1>
      <p className="mt-4 text-lg leading-relaxed text-muted-strong">{t(lead)}</p>
      {note && (
        <p role="note" className="mt-6 rounded-lg bg-warn-soft px-4 py-3 text-warn-ink">
          {t(note)}
        </p>
      )}
      <div className="mt-10 space-y-8">
        {parts.map((k) => (
          <section key={k} aria-labelledby={k}>
            <h2 id={k} className="text-xl font-medium">
              {t(k)}
            </h2>
            <p className="mt-2 leading-relaxed text-muted-strong">{t(`${k}b` as Key)}</p>
          </section>
        ))}
      </div>
      {children && <div className="mt-10 flex flex-wrap gap-3">{children}</div>}
    </article>
  );
}
