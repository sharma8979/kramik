'use client';
import type { Me, SessionView } from '@kramik/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { useT } from '@/components/providers';
import { Alert, Badge, Button, Failure, Field, SignInPrompt, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { useMe } from '@/lib/hooks';

function Profile({ me }: { me: Me }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const [name, setName] = useState(me.name ?? '');
  const [email, setEmail] = useState(me.email ?? '');
  const save = useMutation({
    mutationFn: () => api<Me>('/me', 'PATCH', { name: name.trim() || null, email: email.trim() || null }),
    onSuccess: (d) => qc.setQueryData(['me'], d),
  });
  const fields = save.error instanceof ApiError ? save.error.body.fieldErrors : undefined;
  return (
    <form
      noValidate
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <h2 className="text-xl font-medium">{t('profile')}</h2>
      <p>
        <span className="block text-sm font-medium">{t('mobile')}</span>
        {me.phone}
      </p>
      <Field
        label={t('name')}
        hint={t('optional')}
        autoComplete="name"
        value={name}
        error={fields?.name?.[0]}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label={t('email')}
        hint={t('optional')}
        type="email"
        autoComplete="email"
        value={email}
        error={fields?.email?.[0]}
        onChange={(e) => setEmail(e.target.value)}
      />
      {save.isError && !fields && <Alert>{err(save.error)}</Alert>}
      <div className="flex items-center gap-4">
        <Button type="submit" busy={save.isPending}>
          {t('save')}
        </Button>
        <p role="status" className="text-sm text-ok-ink">
          {save.isSuccess && t('saved')}
        </p>
      </div>
    </form>
  );
}
function Devices() {
  const { t, lang, err } = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['sessions'], queryFn: () => api<SessionView[]>('/me/sessions') });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/me/sessions/${id}`, 'DELETE'),
    onSettled: () => qc.invalidateQueries({ queryKey: ['sessions'] }),
  });
  const when = new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (
    <section aria-labelledby="devices">
      <h2 id="devices" className="mb-4 text-xl font-medium">
        {t('devices')}
      </h2>
      {revoke.isError && <Alert>{err(revoke.error)}</Alert>}
      {q.isPending ? (
        <Skeleton rows={2} />
      ) : q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {q.data.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 py-4">
              <div className="mr-auto min-w-0">
                <p className="max-w-xs truncate">{s.userAgent ?? t('unknownDevice')}</p>
                <p className="text-sm text-muted-strong">{when.format(new Date(s.createdAt))}</p>
              </div>
              {s.current ? (
                <Badge tone="ok">{t('thisDevice')}</Badge>
              ) : (
                <Button variant="secondary" onClick={() => revoke.mutate(s.id)}>
                  {t('revoke')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
export default function AccountPage() {
  const { t, err } = useT();
  const me = useMe();
  const qc = useQueryClient();
  const router = useRouter();
  const out = useMutation({
    mutationFn: () => api('/auth/logout', 'POST'),
    onSuccess: () => {
      // Private data must not outlive the session. "me" becomes signed out at once, without a refetch.
      qc.setQueryData(['me'], null);
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== 'me' });
      router.replace('/');
    }, // private data must not outlive the session
  });
  return (
    <div className="mx-auto max-w-2xl space-y-12 px-4 py-10 sm:px-6 md:py-14">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-3xl font-medium tracking-tight">{t('account')}</h1>
        {me.data && (
          <Button variant="secondary" busy={out.isPending} onClick={() => out.mutate()}>
            {t('signOut')}
          </Button>
        )}
      </div>
      {out.isError && <Alert>{err(out.error)}</Alert>}
      {me.isPending ? (
        <Skeleton />
      ) : me.isError ? (
        <Failure error={me.error} retry={() => void me.refetch()} />
      ) : !me.data ? (
        <SignInPrompt next="/account" />
      ) : (
        <>
          <Profile me={me.data} />
          <Devices />
        </>
      )}
    </div>
  );
}
