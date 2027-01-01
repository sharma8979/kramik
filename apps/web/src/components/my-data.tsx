'use client';
import type { Me, TimeSaved } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError, download } from '@/lib/api';
import { monthText } from '@/lib/format';
import { useSave } from '@/lib/hooks';
import { dropSnapshots } from '@/lib/snapshot';
import { useT } from './providers';
import { Alert, Button, Field, Modal, Section } from './ui';

/** Only shown when there is something real to count. It is an estimate and says so. */
export function TimeSavedNote() {
  const { t, lang } = useT();
  const q = useQuery({ queryKey: ['time-saved'], queryFn: () => api<TimeSaved>('/me/time-saved') });
  const s = q.data;
  if (!s?.visits || !s.minutes) return null;
  return (
    <Section id="time-saved" title={t('timeSaved')}>
      <p className="text-3xl font-medium tracking-tight tabular-nums">
        {s.minutes < 60
          ? t('minutes', { n: s.minutes })
          : t('hoursNumber', { n: (s.minutes / 60).toFixed(1) })}
      </p>
      <p className="text-muted-strong">
        {t('timeSavedNote', { n: s.visits, month: monthText(s.month, lang) })}
      </p>
    </Section>
  );
}
/** A copy of everything, and leaving for good. Both need a recent sign-in, so a borrowed phone is not enough. */
export function MyData({ me }: { me: Me }) {
  const { t, err } = useT();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const [open, setOpen] = useState(false);
  const erase = useSave<null>(() => {
    dropSnapshots();
    qc.setQueryData(['me'], null);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' });
    // A full load, so nothing about the former account stays in memory.
    window.location.assign('/goodbye');
  });
  return (
    <Section id="my-data" title={t('myData')} note={t('myDataNote')}>
      <div className="flex flex-wrap gap-3">
        <Button
          variant="secondary"
          busy={busy}
          onClick={() => {
            setBusy(true);
            setFailed(null);
            download('/me/export', 'kramik-my-data.json', 'POST')
              .catch((e: unknown) => setFailed(e))
              .finally(() => setBusy(false));
          }}
        >
          {t('exportData')}
        </Button>
        <Button variant="secondary" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          {t('eraseAccount')}
        </Button>
      </div>
      {failed instanceof ApiError && (
        <div className="mt-4">
          <Alert>{err(failed)}</Alert>
        </div>
      )}
      <Modal title={t('eraseAccount')} open={open} onClose={() => setOpen(false)}>
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            erase.save('/me/erase', { confirm: String(new FormData(e.currentTarget).get('confirm')).trim() });
          }}
        >
          <p>{t('eraseBody', { phone: me.phone ?? '' })}</p>
          <ul className="list-disc space-y-1 pl-5 text-muted-strong">
            <li>{t('eraseGoes')}</li>
            <li>{t('eraseStays')}</li>
            <li>{t('eraseBookings')}</li>
          </ul>
          <Field name="confirm" label={t('eraseConfirm')} autoComplete="off" required pattern="DELETE" />
          {erase.error && <Alert>{err(erase.error)}</Alert>}
          <div className="flex flex-wrap gap-3">
            <Button type="submit" busy={erase.busy || erase.saved}>
              {t('eraseDo')}
            </Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('cancel')}
            </Button>
          </div>
        </form>
      </Modal>
    </Section>
  );
}
