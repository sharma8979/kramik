'use client';
import type { CategoryView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { BranchFields, FormError, Gate, readBranch, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Button, Failure, Field, Select, Skeleton, TextArea } from '@/components/ui';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';

type Created = { businessId: string; branchId: string };
/** Registers a business, or adds a branch when the address names an existing one. */
function Register() {
  const { t, lang } = useT();
  const router = useRouter();
  const qc = useQueryClient();
  const businessId = useSearchParams().get('business');
  const cats = useQuery({
    queryKey: ['categories'],
    queryFn: () => api<CategoryView[]>('/categories'),
    enabled: !businessId,
  });
  const { save, busy, saved, fieldError, formError } = useSave<Created>((out) => {
    for (const k of ['me', 'provider-businesses', 'provider-branches', 'provider-business'])
      void qc.invalidateQueries({ queryKey: [k] });
    router.push(`/provider/branches/${out.branchId}/hours`);
  });
  return (
    <>
      <h1 className="text-3xl font-medium tracking-tight">
        {t(businessId ? 'addBranch' : 'registerBusiness')}
      </h1>
      <p className="mt-2 mb-8 text-muted-strong">{t('draftNote')}</p>
      {cats.isError ? (
        <Failure error={cats.error} retry={() => void cats.refetch()} />
      ) : !businessId && !cats.data ? (
        <Skeleton />
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            if (businessId) save('/provider/branches', { businessId, ...readBranch(f) });
            else
              save('/provider/businesses', {
                name: text(f, 'name'),
                categorySlug: text(f, 'categorySlug'),
                description: text(f, 'description') || null,
                branch: readBranch(f),
              });
          }}
        >
          {!businessId && (
            <>
              <Field
                name="name"
                label={t('businessName')}
                required
                maxLength={100}
                autoComplete="organization"
                error={fieldError('name')}
              />
              <Select name="categorySlug" label={t('category')} error={fieldError('categorySlug')}>
                {cats.data?.map((c) => (
                  <option key={c.id} value={c.slug}>
                    {(lang === 'hi' && c.nameHi) || c.name}
                  </option>
                ))}
              </Select>
              <TextArea
                name="description"
                label={t('description')}
                maxLength={600}
                error={fieldError('description')}
              />
            </>
          )}
          <BranchFields fieldError={fieldError} />
          <FormError error={formError} />
          <Button type="submit" busy={busy || saved}>
            {t('createDraft')}
          </Button>
        </form>
      )}
    </>
  );
}
export default function NewBusinessPage() {
  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6 md:py-14">
      <Suspense>
        <Gate next="/provider/new">
          <Register />
        </Gate>
      </Suspense>
    </div>
  );
}
