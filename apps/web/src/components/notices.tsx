'use client';
import type { NoticePage, NoticeSettings, NoticeView } from '@kramik/shared';
import { noticeText } from '@kramik/shared/notices';
import { REMINDER_MINUTES } from '@kramik/shared/values';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { dayAndTime } from '@/lib/format';
import { useParty, useSave } from '@/lib/hooks';
import { pollEvery, useLive } from '@/lib/live';
import { pushState, turnOffPush, turnOnPush, type PushState } from '@/lib/push';
import { useT } from './providers';
import { Alert, Button, buttonClass, Check, Choice, cn, Failure, Section, Skeleton } from './ui';

/** Only for people who can have messages. Live, with a slow check in case the connection is lost. */
export function MessageBell() {
  const { t } = useT();
  const qc = useQueryClient();
  const path = usePathname();
  const { known } = useParty();
  const [live, setLive] = useState(false);
  const q = useQuery({
    queryKey: ['unread'],
    queryFn: () => api<{ unread: number }>('/notifications/unread'),
    enabled: known,
    refetchInterval: pollEvery(true),
  });
  useLive(
    known ? { kind: 'inbox' } : null,
    async () => {
      await Promise.all([q.refetch(), qc.invalidateQueries({ queryKey: ['messages'] })]);
    },
    setLive,
  );
  if (!known) return null;
  const n = q.data?.unread ?? 0;
  return (
    <Link
      href="/notifications"
      data-live={live}
      aria-label={n ? t('messagesUnread', { n }) : t('messages')}
      aria-current={path === '/notifications' ? 'page' : undefined}
      className={cn(
        buttonClass('ghost', 'relative size-11 px-0'),
        path === '/notifications' && 'bg-brand-soft',
      )}
    >
      <Bell aria-hidden className="size-5" />
      {n > 0 && (
        <span
          aria-hidden
          className="absolute top-1 right-0.5 min-w-5 rounded-full bg-brand px-1 text-center text-xs leading-5 font-medium text-white tabular-nums"
        >
          {n > 9 ? '9+' : n}
        </span>
      )}
    </Link>
  );
}

function Message({ m, now, onOpen }: { m: NoticeView; now: number; onOpen: () => void }) {
  const { t, lang } = useT();
  const { title, body } = noticeText(m.type, lang, m.data);
  const to = m.bookingId ? `/bookings/${m.bookingId}` : m.data.caseId ? `/support/${m.data.caseId}` : null;
  const zone = String(m.data.timezone ?? 'Asia/Kolkata');
  const how = (s: string) =>
    s === 'DEAD' ? 'notSent' : s === 'ATTEMPTED' || s === 'DELIVERED' ? 'alsoSent' : 'sending';
  return (
    <article className="relative flex gap-4 py-5">
      <span
        aria-hidden
        className={cn('mt-2 size-2.5 shrink-0 rounded-full', m.readAt ? 'bg-transparent' : 'bg-brand')}
      />
      <div className="min-w-0 flex-1">
        <h2 className={cn('text-lg', !m.readAt && 'font-medium')}>
          {to ? (
            <Link href={to} onClick={onOpen} className="after:absolute after:inset-0 hover:text-brand-dark">
              {title}
            </Link>
          ) : (
            title
          )}
          {!m.readAt && <span className="sr-only"> ({t('unreadMark')})</span>}
        </h2>
        <p>{body}</p>
        <p className="mt-1 text-sm text-muted-strong tabular-nums">
          {[
            dayAndTime(m.createdAt, lang, zone, now, t),
            ...m.sent.filter((s) => s.status !== 'OBSOLETE').map((s) => t(`${how(s.status)}_${s.channel}`)),
          ].join(' · ')}
        </p>
      </div>
    </article>
  );
}

const PENDING = ['SCHEDULED', 'QUEUED', 'FAILED'];
export function Inbox() {
  const { t, err } = useT();
  const qc = useQueryClient();
  const q = useInfiniteQuery({
    queryKey: ['messages'],
    queryFn: ({ pageParam }) =>
      api<NoticePage>(`/notifications?limit=20${pageParam && `&cursor=${pageParam}`}`),
    initialPageParam: '',
    getNextPageParam: (p) => p.nextCursor ?? undefined,
    // Sending happens in the background and says nothing when it is done.
    refetchInterval: (r) =>
      r.state.data?.pages.some((p) => p.items.some((m) => m.sent.some((s) => PENDING.includes(s.status)))) &&
      5000,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['messages'] });
    void qc.invalidateQueries({ queryKey: ['unread'] });
  };
  const all = useSave<null>(refresh);
  if (!q.data)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={4} />;
  const items = q.data.pages.flatMap((p) => p.items);
  if (!items.length) return <p className="border-y border-line py-8 text-lg">{t('noMessages')}</p>;
  return (
    <div>
      {q.data.pages[0]!.unread > 0 && (
        <Button
          variant="secondary"
          className="mb-3"
          busy={all.busy}
          onClick={() => all.save('/notifications/read-all')}
        >
          {t('markAllRead')}
        </Button>
      )}
      {all.error && <Alert>{err(all.error)}</Alert>}
      <ul className="divide-y divide-line border-y border-line">
        {items.map((m) => (
          <li key={m.id}>
            <Message
              m={m}
              now={q.dataUpdatedAt}
              onOpen={() => {
                if (!m.readAt)
                  void api(`/notifications/${m.id}/read`, 'PATCH')
                    .then(refresh)
                    .catch(() => undefined);
              }}
            />
          </li>
        ))}
      </ul>
      {q.hasNextPage && (
        <Button
          variant="secondary"
          className="mt-4"
          busy={q.isFetchingNextPage}
          onClick={() => void q.fetchNextPage()}
        >
          {t('showMore')}
        </Button>
      )}
    </div>
  );
}

function PushSettings({ s, reload }: { s: NoticeSettings; reload: () => void }) {
  const { t, err } = useT();
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    void pushState(s).then(setState);
  }, [s]);
  const run = async (fn: () => Promise<PushState>) => {
    setBusy(true);
    setError(null);
    try {
      setState(await fn());
      reload();
    } catch (e) {
      setError(e);
    }
    setBusy(false);
  };
  return (
    <div>
      <h3 className="font-medium">{t('pushTitle')}</h3>
      <p className="mt-1 text-muted-strong">{t('pushBody')}</p>
      {s.simulated.push && <p className="mt-1 text-sm text-warn-ink">{t('simulatedSend')}</p>}
      <div role="status" className="mt-3 space-y-3">
        {state === 'on' && <p className="font-medium text-ok-ink">{t('pushIsOn')}</p>}
        {state === 'denied' && <p className="text-warn-ink">{t('pushDenied')}</p>}
        {state === 'unsupported' && <p className="text-warn-ink">{t('pushUnsupported')}</p>}
      </div>
      {state === 'off' && (
        <Button className="mt-1" busy={busy} onClick={() => void run(() => turnOnPush(s))}>
          {t('pushOn')}
        </Button>
      )}
      {state === 'on' && (
        <Button
          variant="secondary"
          className="mt-3"
          busy={busy}
          onClick={() => void run(async () => (await turnOffPush(), 'off'))}
        >
          {t('pushOff')}
        </Button>
      )}
      {s.devices > 1 && (
        <p className="mt-2 text-sm text-muted-strong">{t('pushDevices', { n: s.devices })}</p>
      )}
      {!!error && (
        <div className="mt-3">
          <Alert>{err(error)}</Alert>
        </div>
      )}
    </div>
  );
}

export function MessageSettings({ showDevInbox }: { showDevInbox: boolean }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['message-settings'],
    queryFn: () => api<NoticeSettings>('/notification-preferences'),
  });
  const save = useSave<NoticeSettings>((v) => qc.setQueryData(['message-settings'], v));
  // Shows the choice at once; if saving fails, it goes back to what the server has.
  const [choice, setChoice] = useState<Partial<NoticeSettings>>({});
  if (!q.data)
    return q.isError ? <Failure error={q.error} retry={() => void q.refetch()} /> : <Skeleton rows={3} />;
  const s = save.busy ? { ...q.data, ...choice } : q.data;
  const set = (body: Partial<NoticeSettings>) => {
    setChoice(body);
    save.save('/notification-preferences', body, 'PATCH');
  };
  const own = s.reminderMinutes;
  return (
    <Section id="message-settings" title={t('messageSettings')}>
      <div className="space-y-8">
        <fieldset className="max-w-xl space-y-2">
          <legend className="mb-2 font-medium">{t('remindMe')}</legend>
          <Choice
            name="remind"
            checked={own === null}
            disabled={save.busy}
            onChange={() => set({ reminderMinutes: null })}
          >
            {t('remindShop')}
          </Choice>
          <Choice
            name="remind"
            checked={own !== null}
            disabled={save.busy}
            onChange={() => set({ reminderMinutes: [15] })}
          >
            {t('remindOwn')}
          </Choice>
          {own && (
            <div className="pl-4">
              {REMINDER_MINUTES.map((n) => (
                <Check
                  key={n}
                  label={t('remindAt', { n })}
                  checked={own.includes(n)}
                  disabled={save.busy}
                  onChange={() =>
                    set({ reminderMinutes: own.includes(n) ? own.filter((x) => x !== n) : [...own, n] })
                  }
                />
              ))}
              <p className="text-sm text-muted-strong">{t('remindNone')}</p>
            </div>
          )}
        </fieldset>
        <PushSettings s={q.data} reload={() => void q.refetch()} />
        <div>
          <Check
            label={t('smsConsent')}
            checked={s.sms}
            disabled={save.busy}
            onChange={() => set({ sms: !s.sms })}
          />
          <p className="pl-8 text-sm text-muted-strong">
            {t('smsConsentNote')} {s.simulated.sms && t('simulatedSend')}
          </p>
        </div>
        {s.marketingAvailable && (
          <div>
            <Check
              label={t('marketingConsent')}
              checked={s.marketing}
              disabled={save.busy}
              onChange={() => set({ marketing: !s.marketing })}
            />
            <p className="pl-8 text-sm text-muted-strong">{t('marketingNote')}</p>
          </div>
        )}
        <p role="status" className="text-sm text-ok-ink">
          {save.saved && !save.busy && t('savedBusiness')}
        </p>
        {save.error && <Alert>{err(save.error)}</Alert>}
        {showDevInbox && (
          <Link href="/dev/messages" className="text-brand-dark underline underline-offset-4">
            {t('devMessages')}
          </Link>
        )}
      </div>
    </Section>
  );
}
