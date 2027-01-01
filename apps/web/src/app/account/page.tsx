'use client';
import type { AttendeeView, InvitationView, ListingView, Me, SessionView } from '@kramik/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { SecondStepCard } from '@/components/admin/second-step';
import { ListingCard } from '@/components/listing';
import { MyData, TimeSavedNote } from '@/components/my-data';
import { useSavedPlace } from '@/components/place-picker';
import { useT } from '@/components/providers';
import { turnOffPush } from '@/lib/push';
import { dropSnapshots } from '@/lib/snapshot';
import { Alert, Badge, Button, Failure, Field, SignInPrompt, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { deviceName } from '@/lib/format';
import { useMe } from '@/lib/hooks';
import { usePlace } from '@/lib/place';
import type { Key } from '@/lib/i18n';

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
  const named = (ua: string | null) => {
    const d = deviceName(ua);
    return d ? t('deviceOn', d) : t('unknownDevice');
  };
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
                <p className="max-w-xs truncate">{named(s.userAgent)}</p>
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
function Invitations() {
  const { t, err } = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['invitations'], queryFn: () => api<InvitationView[]>('/me/invitations') });
  const answer = useMutation({
    mutationFn: ({ id, yes }: { id: string; yes: boolean }) =>
      api(`/me/invitations/${id}/${yes ? 'accept' : 'decline'}`, 'POST'),
    onSettled: () =>
      Promise.all(
        ['invitations', 'me', 'provider-branches'].map((k) => qc.invalidateQueries({ queryKey: [k] })),
      ),
  });
  if (!q.data?.length) return null;
  return (
    <section aria-labelledby="inv">
      <h2 id="inv" className="mb-4 text-xl font-medium">
        {t('invitations')}
      </h2>
      {answer.isError && <Alert>{err(answer.error)}</Alert>}
      <ul className="divide-y divide-line border-y border-line">
        {q.data.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-3 py-4">
            <p className="mr-auto">
              {t('invitedAs', { business: i.businessName, role: t(`role_${i.role}` as Key) })}
            </p>
            <Button busy={answer.isPending} onClick={() => answer.mutate({ id: i.id, yes: true })}>
              {t('accept')}
            </Button>
            <Button
              variant="secondary"
              disabled={answer.isPending}
              onClick={() => answer.mutate({ id: i.id, yes: false })}
            >
              {t('decline')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
function People() {
  const { t, err } = useT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['attendees'], queryFn: () => api<AttendeeView[]>('/me/attendees') });
  const remove = useMutation({
    mutationFn: (id: string) => api(`/me/attendees/${id}`, 'DELETE'),
    onSettled: () => qc.invalidateQueries({ queryKey: ['attendees'] }),
  });
  return (
    <section aria-labelledby="people">
      <h2 id="people" className="mb-4 text-xl font-medium">
        {t('people')}
      </h2>
      {remove.isError && <Alert>{err(remove.error)}</Alert>}
      {q.isPending ? (
        <Skeleton rows={1} />
      ) : q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !q.data.length ? (
        <p className="text-muted-strong">{t('noPeople')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {q.data.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-3 py-3">
              <p className="mr-auto">
                {p.name}{' '}
                {p.relationship && (
                  <span className="text-muted-strong">{t(`rel_${p.relationship}` as Key)}</span>
                )}
              </p>
              <Button
                variant="secondary"
                aria-label={`${t('remove')}: ${p.name}`}
                busy={remove.isPending && remove.variables === p.id}
                onClick={() => remove.mutate(p.id)}
              >
                {t('remove')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
function SavedBusinesses() {
  const { t } = useT();
  const q = useQuery({ queryKey: ['favourites'], queryFn: () => api<ListingView[]>('/me/favourites') });
  return (
    <section aria-labelledby="saved">
      <h2 id="saved" className="mb-2 text-xl font-medium">
        {t('savedPlaces')}
      </h2>
      {q.isPending ? (
        <Skeleton rows={2} />
      ) : q.isError ? (
        <Failure error={q.error} retry={() => void q.refetch()} />
      ) : !q.data.length ? (
        <p className="text-muted-strong">{t('noSaved')}</p>
      ) : (
        <ul className="divide-y divide-line border-y border-line">
          {q.data.map((i) => (
            <li key={i.id}>
              <ListingCard item={i} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
/** Areas searched before. They are kept on this device only, so Kramik never learns where somebody lives. */
function SavedPlaces() {
  const { t } = useT();
  useSavedPlace();
  const { recent, forget } = usePlace();
  if (!recent.length) return null;
  return (
    <section aria-labelledby="places">
      <h2 id="places" className="text-xl font-medium">
        {t('savedAreas')}
      </h2>
      <p className="mt-1 mb-3 text-muted-strong">{t('savedAreasNote')}</p>
      <ul className="divide-y divide-line border-y border-line">
        {recent.map((r) => (
          <li key={r.label} className="flex items-center justify-between gap-4 py-2">
            {r.label}
            <Button variant="ghost" aria-label={`${t('forget')}: ${r.label}`} onClick={() => forget(r.label)}>
              {t('forget')}
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
export default function AccountPage() {
  const { t, err } = useT();
  const me = useMe();
  const qc = useQueryClient();
  const router = useRouter();
  const out = useMutation({
    mutationFn: async () => {
      // Before the session ends, while this device may still be taken off the list.
      await turnOffPush().catch(() => undefined);
      return api('/auth/logout', 'POST');
    },
    onSuccess: () => {
      // Private data must not outlive the session. "me" becomes signed out at once, without a refetch.
      dropSnapshots();
      qc.setQueryData(['me'], null);
      qc.removeQueries({ predicate: (query) => query.queryKey[0] !== 'me' });
      router.replace('/');
    },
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
          <Invitations />
          <TimeSavedNote />
          <Profile me={me.data} />
          <People />
          <SavedBusinesses />
          <SavedPlaces />
          <Devices />
          <SecondStepCard />
          <MyData me={me.data} />
          <Link href="/support" className="inline-flex min-h-11 items-center underline underline-offset-4">
            {t('support')}
          </Link>
        </>
      )}
    </div>
  );
}
