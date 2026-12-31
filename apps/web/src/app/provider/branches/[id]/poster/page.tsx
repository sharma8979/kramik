'use client';
import { Printer } from 'lucide-react';
import { BranchFrame, useBranch } from '@/components/provider/branch-frame';
import { ScreenLink } from '@/components/provider/screen-link';
import { useT } from '@/components/providers';
import { Qr } from '@/components/qr';
import { Badge, Button } from '@/components/ui';
import { strings } from '@/lib/strings';

function Screen({ branchId }: { branchId: string }) {
  const { can } = useBranch(branchId);
  return can('branch.settings') ? (
    <div className="mt-12 print:hidden">
      <ScreenLink branchId={branchId} />
    </div>
  ) : null;
}
export default function PosterPage() {
  const { t } = useT();
  return (
    <BranchFrame>
      {(b) => {
        // The page only renders this after signing in, so the address of this site is known.
        const url = `${window.location.origin}/book/${b.id}?source=qr`;
        return (
          <>
            <div className="mb-6 flex flex-wrap items-center justify-between gap-4 print:hidden">
              <p className="max-w-xl text-muted-strong">{t('posterNote')}</p>
              <Button onClick={() => window.print()}>
                <Printer aria-hidden className="size-4" /> {t('print')}
              </Button>
            </div>
            {/* Always in both languages: customers read it, not the person printing it. */}
            <section
              aria-label={t('poster')}
              className="mx-auto max-w-md rounded-2xl border border-line p-8 text-center print:max-w-none print:border-0"
            >
              <p className="text-3xl font-medium tracking-tight">{b.businessName}</p>
              <p className="mt-1 text-muted-strong">
                {b.name}, {b.locality}
              </p>
              <Qr value={url} label={url} className="mx-auto my-6 w-full max-w-72 print:max-w-96" />
              <p lang="en" className="text-xl font-medium">
                {strings.posterScan[0]}
              </p>
              <p lang="hi" className="mt-1 text-xl font-medium">
                {strings.posterScan[1]}
              </p>
              <p className="mt-3 text-muted-strong">
                <span lang="en">{strings.posterNoApp[0]}</span> ·{' '}
                <span lang="hi">{strings.posterNoApp[1]}</span>
              </p>
              <p className="mt-6 text-sm break-all text-muted-strong">{url}</p>
              {b.verificationStatus !== 'VERIFIED' && (
                <p className="mt-4 print:hidden">
                  <Badge tone="warn">{t('notBookable')}</Badge>
                </p>
              )}
            </section>
            <Screen branchId={b.id} />
          </>
        );
      }}
    </BranchFrame>
  );
}
