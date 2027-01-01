'use client';
import type { ProviderBranchView } from '@kramik/shared';
import { CaseList } from '@/components/case';
import { useT } from '@/components/providers';
import { BranchFrame } from '@/components/provider/branch-frame';

function Cases({ b }: { b: ProviderBranchView }) {
  const { t } = useT();
  return (
    <div className="space-y-6">
      <p className="max-w-2xl text-muted-strong">{t('complaintsShopNote')}</p>
      <CaseList
        path={`/provider/businesses/${b.businessId}/complaints`}
        queryKey={['shop-cases', b.businessId]}
        href={(id) => `/provider/branches/${b.id}/cases/${id}`}
        side="staff"
        empty={
          <p className="rounded-2xl border border-line bg-white px-5 py-6 text-lg">{t('complaintsNone')}</p>
        }
      />
    </div>
  );
}
export default function CasesPage() {
  return <BranchFrame>{(b) => <Cases b={b} />}</BranchFrame>;
}
