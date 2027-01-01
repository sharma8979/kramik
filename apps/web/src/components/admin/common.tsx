'use client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';
import { FormError, text } from '../provider/common';
import { useT } from '../providers';
import { Button, Failure, Skeleton, TextArea } from '../ui';

export const PageTitle = ({ children, note }: { children: ReactNode; note?: string }) => (
  <header className="mb-6 space-y-2">
    <h1 className="text-3xl font-medium tracking-tight">{children}</h1>
    {note && <p className="max-w-2xl text-muted-strong">{note}</p>}
  </header>
);
/** Loads something and shows it, a placeholder or what went wrong. */
export function Load<D>({
  path,
  queryKey,
  every,
  children,
}: {
  path: string;
  queryKey: unknown[];
  every?: number;
  children: (d: D, fresh: boolean) => ReactNode;
}) {
  const q = useQuery({
    queryKey,
    queryFn: () => api<D>(path),
    refetchInterval: every,
    placeholderData: (old) => old,
  });
  if (!q.data)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={5} />;
  return <>{children(q.data, !q.isPlaceholderData)}</>;
}
/** Everything an administrator changes needs a reason, which goes into the audit history. */
export function ReasonForm({
  path,
  method,
  body,
  label,
  note,
  submit,
  refresh,
  onClose,
  children,
}: {
  path: string;
  method?: string;
  /** Everything except the reason. */
  body?: (f: FormData) => object;
  label?: string;
  note?: string;
  submit?: string;
  refresh: unknown[][];
  onClose: () => void;
  children?: (fieldError: (k: string) => string | undefined) => ReactNode;
}) {
  const { t } = useT();
  const qc = useQueryClient();
  const s = useSave(() => {
    for (const queryKey of refresh) void qc.invalidateQueries({ queryKey });
    onClose();
  });
  return (
    <form
      className="max-w-xl space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        s.save(path, { ...body?.(f), reason: text(f, 'reason') }, method);
      }}
    >
      {note && <p className="text-muted-strong">{note}</p>}
      {children?.(s.fieldError)}
      <TextArea
        name="reason"
        label={label ?? t('reasonAudit')}
        required
        minLength={5}
        maxLength={300}
        error={s.fieldError('reason')}
      />
      <FormError error={s.formError} />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" busy={s.busy}>
          {submit ?? t('confirm')}
        </Button>
        <Button variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
