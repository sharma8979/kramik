'use client';
import type { DisplayLinkView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';
import { useT } from '../providers';
import { Alert, Button, Failure, Field, Section, Skeleton } from '../ui';

/** The link for a television or tablet in the shop. Anyone who has it can see the tokens, so it can be replaced. */
export function ScreenLink({ branchId }: { branchId: string }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const key = ['display-link', branchId];
  const q = useQuery({
    queryKey: key,
    queryFn: () => api<DisplayLinkView>(`/provider/branches/${branchId}/display`),
    // Loading again would forget the link, which is shown only once.
    staleTime: Infinity,
    gcTime: 0,
  });
  const save = useSave<DisplayLinkView>((v) => qc.setQueryData(key, v));
  const set = (enabled: boolean) => save.save(`/provider/branches/${branchId}/display`, { enabled });
  const url = q.data?.path && `${window.location.origin}${q.data.path}`;
  return (
    <Section id="screen" title={t('screenTitle')} note={t('screenBody')}>
      {!q.data ? (
        q.isError ? (
          <Failure error={q.error} retry={() => void q.refetch()} />
        ) : (
          <Skeleton rows={1} />
        )
      ) : (
        <div className="max-w-xl space-y-4">
          <p role="status">{t(url ? 'screenOnce' : q.data.enabled ? 'screenOn' : 'screenOffNow')}</p>
          {url && <Field label={t('link')} readOnly value={url} onFocus={(e) => e.currentTarget.select()} />}
          <div className="flex flex-wrap gap-3">
            {url && (
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-h-11 items-center text-brand-dark underline underline-offset-4"
              >
                {t('screenOpen')}
              </a>
            )}
            <Button
              variant={q.data.enabled ? 'secondary' : 'primary'}
              busy={save.busy}
              onClick={() => set(true)}
            >
              {t(q.data.enabled ? 'screenNew' : 'screenMake')}
            </Button>
            {q.data.enabled && (
              <Button variant="secondary" disabled={save.busy} onClick={() => set(false)}>
                {t('screenStop')}
              </Button>
            )}
          </div>
          {save.error && <Alert>{err(save.error)}</Alert>}
        </div>
      )}
    </Section>
  );
}
