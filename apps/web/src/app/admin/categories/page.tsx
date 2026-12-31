'use client';
import type { AdminCategoryView } from '@kramik/shared';
import { CATEGORY_STATUSES } from '@kramik/shared/values';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { CategoryOnlyFields, PolicyFields, readCategoryRules } from '@/components/policy-fields';
import { FormError, text } from '@/components/provider/common';
import { useT } from '@/components/providers';
import { Badge, Button, cn, Failure, Field, Select, Skeleton, TextArea } from '@/components/ui';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';

const box = 'mt-4 max-w-2xl space-y-4 rounded-xl border border-line p-4 sm:p-5';
function useCategorySave(done: () => void) {
  const qc = useQueryClient();
  return useSave<AdminCategoryView[]>((out) => {
    qc.setQueryData(['admin-categories'], out);
    void qc.invalidateQueries({ queryKey: ['categories'] });
    done();
  });
}
const Actions = ({ busy, done }: { busy: boolean; done: () => void }) => {
  const { t } = useT();
  return (
    <div className="flex gap-3">
      <Button type="submit" busy={busy}>
        {t('save')}
      </Button>
      <Button variant="ghost" onClick={done}>
        {t('cancel')}
      </Button>
    </div>
  );
};
function EditForm({ c, done }: { c: AdminCategoryView; done: () => void }) {
  const { t } = useT();
  const { save, busy, fieldError, formError } = useCategorySave(done);
  return (
    <form
      className={box}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        save(
          `/admin/categories/${c.id}`,
          {
            name: text(f, 'name'),
            nameHi: text(f, 'nameHi') || null,
            reason: text(f, 'reason'),
            ...(f.get('status') !== c.status ? { status: f.get('status') } : {}),
          },
          'PATCH',
        );
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          name="name"
          label={t('nameEn')}
          required
          maxLength={60}
          defaultValue={c.name}
          error={fieldError('name')}
        />
        <Field
          name="nameHi"
          label={t('serviceNameHi')}
          hint={t('optional')}
          maxLength={60}
          lang="hi"
          defaultValue={c.nameHi ?? ''}
          error={fieldError('nameHi')}
        />
      </div>
      <Select name="status" label={t('status')} defaultValue={c.status} error={fieldError('status')}>
        {CATEGORY_STATUSES.map((s) => (
          <option key={s} value={s}>
            {t(`catStatus_${s}`)}
          </option>
        ))}
      </Select>
      <TextArea
        name="reason"
        label={t('reasonAudit')}
        required
        minLength={10}
        maxLength={500}
        error={fieldError('reason')}
      />
      <FormError error={formError} />
      <Actions busy={busy} done={done} />
    </form>
  );
}
function RulesForm({
  c,
  rules,
  done,
}: {
  c: AdminCategoryView;
  rules: NonNullable<AdminCategoryView['policy']>;
  done: () => void;
}) {
  const { t } = useT();
  const { save, busy, fieldError, formError } = useCategorySave(done);
  return (
    <form
      className={box}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        save(`/admin/categories/${c.id}/policy`, { rules: readCategoryRules(f), reason: text(f, 'reason') });
      }}
    >
      <p className="text-muted-strong">{t('rulesNote')}</p>
      <PolicyFields rules={rules} fieldError={fieldError} />
      <CategoryOnlyFields rules={rules} fieldError={fieldError} />
      <TextArea
        name="reason"
        label={t('reasonAudit')}
        required
        minLength={10}
        maxLength={500}
        error={fieldError('reason')}
      />
      <FormError error={formError} />
      <Actions busy={busy} done={done} />
    </form>
  );
}
function AddForm({ parents, done }: { parents: AdminCategoryView[]; done: () => void }) {
  const { t } = useT();
  const { save, busy, fieldError, formError } = useCategorySave(done);
  return (
    <form
      className={box}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        save('/admin/categories', {
          parentId: f.get('parentId'),
          slug: text(f, 'slug'),
          name: text(f, 'name'),
          nameHi: text(f, 'nameHi') || null,
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Select name="parentId" label={t('parentCategory')} error={fieldError('parentId')}>
          {parents.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </Select>
        <Field
          name="slug"
          label={t('shortName')}
          required
          maxLength={60}
          autoCapitalize="none"
          error={fieldError('slug')}
        />
        <Field name="name" label={t('nameEn')} required maxLength={60} error={fieldError('name')} />
        <Field
          name="nameHi"
          label={t('serviceNameHi')}
          hint={t('optional')}
          maxLength={60}
          lang="hi"
          error={fieldError('nameHi')}
        />
      </div>
      <FormError error={formError} />
      <Actions busy={busy} done={done} />
    </form>
  );
}
export default function CategoriesPage() {
  const { t, lang } = useT();
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['admin-categories'],
    queryFn: () => api<AdminCategoryView[]>('/admin/categories'),
  });
  const close = () => setOpen(null);
  const tops = q.data?.filter((c) => !c.parentId) ?? [];
  const ordered = tops.flatMap((p) => [p, ...(q.data?.filter((c) => c.parentId === p.id) ?? [])]);
  return (
    <>
      <h1 className="mb-6 text-3xl font-medium tracking-tight">{t('adminCategories')}</h1>
      {q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !q.data ? (
        <Skeleton rows={5} />
      ) : (
        <>
          <ul className="divide-y divide-line border-y border-line">
            {ordered.map((c) => {
              const name = (lang === 'hi' && c.nameHi) || c.name;
              const rules = c.policy ?? tops.find((p) => p.id === c.parentId)?.policy;
              return (
                <li key={c.id} className={cn('py-4', c.parentId && 'pl-6 sm:pl-10')}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className="mr-auto min-w-0">
                      <h2 className="font-medium">
                        {name}{' '}
                        <Badge tone={c.status === 'ENABLED' ? 'ok' : 'neutral'}>
                          {t(`catStatus_${c.status}`)}
                        </Badge>{' '}
                        {c.clinical && <Badge tone="brand">{t('clinical')}</Badge>}
                      </h2>
                      <p className="text-sm text-muted-strong">
                        {t('businesses')}: {c.businessCount}.{' '}
                        {c.policyVersion ? t('policyVersion', { n: c.policyVersion }) : t('inheritsPolicy')}
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      aria-label={`${t('edit')}: ${name}`}
                      onClick={() => setOpen(c.id)}
                    >
                      {t('edit')}
                    </Button>
                    {rules && (
                      <Button
                        variant="ghost"
                        className="px-2"
                        aria-label={`${t('editRules')}: ${name}`}
                        onClick={() => setOpen(`r${c.id}`)}
                      >
                        {t('editRules')}
                      </Button>
                    )}
                  </div>
                  {open === c.id && <EditForm c={c} done={close} />}
                  {rules && open === `r${c.id}` && <RulesForm c={c} rules={rules} done={close} />}
                </li>
              );
            })}
          </ul>
          <div className="mt-6">
            {open === 'new' ? (
              <AddForm parents={tops} done={close} />
            ) : (
              <Button onClick={() => setOpen('new')}>{t('addSubcategory')}</Button>
            )}
          </div>
        </>
      )}
    </>
  );
}
