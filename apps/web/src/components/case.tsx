'use client';
import type { CaseEventView, ComplaintRow, ComplaintView, Page } from '@kramik/shared';
import { FileText } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { More, usePages } from '@/components/pages';
import { useT } from '@/components/providers';
import { Badge, Button, cn, Failure, Skeleton } from '@/components/ui';
import { download } from '@/lib/api';
import { dateTime } from '@/lib/format';
import type { Key } from '@/lib/i18n';

const TONE = {
  OPEN: 'warn',
  APPEALED: 'warn',
  ASSIGNED: 'brand',
  AWAITING_CUSTOMER: 'warn',
  RESOLVED: 'ok',
  CLOSED: 'neutral',
} as const;
export function CaseStatus({ status, side }: { status: ComplaintRow['status']; side: 'customer' | 'staff' }) {
  const { t } = useT();
  return (
    <Badge tone={TONE[status]}>
      {t(status === 'AWAITING_CUSTOMER' && side === 'customer' ? 'case_YOUR_ANSWER' : `case_${status}`)}
    </Badge>
  );
}
/** Who wrote it, seen from the reader's side. */
const WHO = {
  CUSTOMER: 'caseCustomer',
  BUSINESS: 'caseShop',
  PLATFORM: 'caseKramik',
  SYSTEM: 'caseKramik',
} as const;
/** Steps without words of their own are told in one line. */
const SAID = ['OPENED', 'MESSAGE', 'APPEAL', 'ASK_SHOP', 'NOTE', 'RESOLVED', 'CLOSED', 'REFUND'];
export function CaseThread({ c, files }: { c: ComplaintView; files: string }) {
  const { t, lang } = useT();
  const line = (e: CaseEventView) =>
    e.type === 'MESSAGE' || e.type === 'OPENED' ? null : t(`caseEvent_${e.type}` as Key);
  return (
    <ol className="space-y-4">
      {c.events.map((e) => (
        <li
          key={e.id}
          className={cn(
            'max-w-xl rounded-2xl border px-4 py-3',
            e.internal ? 'border-dashed border-control' : 'border-line',
            e.mine && 'ml-auto border-transparent bg-brand-soft',
          )}
        >
          <p className="flex flex-wrap justify-between gap-x-4 text-sm text-muted-strong">
            <span>
              {e.mine ? t('you') : t(WHO[e.by])}
              {line(e) && ` · ${line(e)}`}
            </span>
            <time dateTime={e.at} className="tabular-nums">
              {dateTime(e.at, lang)}
            </time>
          </p>
          {SAID.includes(e.type) && e.message && (
            <p className="mt-1 break-words whitespace-pre-line">{e.message}</p>
          )}
          {e.hasFile && (
            <Button
              variant="ghost"
              className="-ml-3 px-3"
              onClick={() => void download(`${files}/${e.id}`, `${c.reference}`)}
            >
              <FileText aria-hidden className="size-4" /> {t('caseOpenFile')}
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}
/** A list of cases. `side` decides what a waiting case is called. */
export function CaseList({
  path,
  queryKey,
  href,
  empty,
  side,
}: {
  path: string;
  queryKey: unknown[];
  href: (id: string) => string;
  empty: ReactNode;
  side: 'customer' | 'staff';
}) {
  const { t, lang } = useT();
  const { q, items: rows } = usePages<Page<ComplaintRow>>(path, queryKey);
  if (!rows) return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton />;
  if (!rows.length) return <>{empty}</>;
  return (
    <>
      <ul className="divide-y divide-line border-y border-line">
        {rows.map((c) => (
          <li key={c.id}>
            <Link
              href={href(c.id)}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-4 hover:text-brand-dark"
            >
              <span className="mr-auto min-w-0">
                <span className="block font-medium">{t(`caseAbout_${c.category}`)}</span>
                <span className="block text-sm text-muted-strong">
                  {[c.reference, c.businessName, c.bookingReference, dateTime(c.updatedAt, lang)]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <CaseStatus status={c.status} side={side} />
            </Link>
          </li>
        ))}
      </ul>
      <More q={q} />
    </>
  );
}
