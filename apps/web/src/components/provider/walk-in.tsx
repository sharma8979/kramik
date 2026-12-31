'use client';
import type { AvailabilityView, BoardView, WalkInView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { SlotPicker } from '@/components/booking/slots';
import { api } from '@/lib/api';
import { useSave } from '@/lib/hooks';
import { Qr } from '../qr';
import { useT } from '../providers';
import { Alert, Button, Choice, Failure, Field, Modal, Select, Skeleton } from '../ui';
import { FormError } from './common';

function Form({ board, onDone }: { board: BoardView; onDone: () => void }) {
  const { t, lang } = useT();
  const qc = useQueryClient();
  const [services, setServices] = useState<string[]>([]);
  const [staffId, setStaffId] = useState('');
  const [when, setWhen] = useState<'NOW' | 'LATER' | 'DROP_OFF'>('NOW');
  const later = when === 'LATER';
  const dropOff = when === 'DROP_OFF';
  const [date, setDate] = useState('');
  const [startAt, setStartAt] = useState('');
  const [label, setLabel] = useState('');
  const [made, setMade] = useState<WalkInView | null>(null);
  const { id } = board.branch;
  const save = useSave<WalkInView>((w) => {
    setMade(w);
    void qc.invalidateQueries({ queryKey: ['board', id] });
    void qc.invalidateQueries({ queryKey: ['calendar', id] });
    void qc.invalidateQueries({ queryKey: ['jobs', id] });
  });
  const query = new URLSearchParams({
    serviceIds: services.join(','),
    ...(staffId && { staffId }),
    ...(date && { date }),
  });
  const times = useQuery({
    queryKey: ['availability', id, query.toString()],
    queryFn: () => api<AvailabilityView>(`/branches/${id}/availability?${query}`),
    enabled: later && services.length > 0,
    placeholderData: (p) => p,
  });
  if (made) {
    const url = `${window.location.origin}${made.claimPath}`;
    return (
      <div className="space-y-4 text-center">
        <p role="status" className="text-4xl font-medium tabular-nums">
          {t(dropOff ? 'jobNo' : 'walkInDone', { n: made.token })}
        </p>
        <Qr value={url} label={t('walkInScan')} className="mx-auto size-52" />
        <p className="text-muted-strong">{t('walkInScan')}</p>
        <Field label={t('link')} readOnly value={url} onFocus={(e) => e.target.select()} />
        <Button className="w-full" onClick={onDone}>
          {t('doneClose')}
        </Button>
      </div>
    );
  }
  const a = times.data;
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.save('/provider/walk-ins', {
          branchId: id,
          serviceIds: services,
          staffId: dropOff ? null : staffId || null,
          label: label.trim() || null,
          startAt: later ? startAt : null,
          dropOff,
        });
      }}
    >
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{t('stepServices')}</legend>
        <div className="space-y-2">
          {board.services.map((s) => (
            <Choice
              key={s.id}
              type="checkbox"
              checked={services.includes(s.id)}
              onChange={() => {
                setServices(
                  services.includes(s.id) ? services.filter((x) => x !== s.id) : [...services, s.id],
                );
                setStartAt('');
              }}
            >
              {(lang === 'hi' && s.nameHi) || s.name}{' '}
              <span className="text-sm text-muted-strong">{t('minutes', { n: s.durationMin })}</span>
            </Choice>
          ))}
        </div>
      </fieldset>
      <Select
        label={t('withStaff')}
        disabled={dropOff}
        value={dropOff ? '' : staffId}
        onChange={(e) => {
          setStaffId(e.target.value);
          setStartAt('');
        }}
      >
        <option value="">{t('anyone')}</option>
        {board.resources.map(
          (r) =>
            r.staffId &&
            r.status === 'ACTIVE' && (
              <option key={r.id} value={r.staffId}>
                {r.name}
              </option>
            ),
        )}
      </Select>
      <Field
        label={t('walkInName')}
        hint={t('optional')}
        maxLength={40}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
      />
      <div role="radiogroup" aria-label={t('whenLabel')} className="grid gap-2 sm:grid-cols-2">
        <Choice name="when" checked={when === 'NOW'} onChange={() => setWhen('NOW')}>
          {t('walkInNow')}
        </Choice>
        <Choice name="when" checked={later} onChange={() => setWhen('LATER')}>
          {t('walkInLater')}
        </Choice>
        {board.branch.modes.includes('DROP_OFF') && (
          <Choice name="when" checked={dropOff} onChange={() => setWhen('DROP_OFF')}>
            {t('walkInDropOff')}
          </Choice>
        )}
      </div>
      {later &&
        services.length > 0 &&
        (times.isError ? (
          <Failure error={times.error} retry={() => void times.refetch()} />
        ) : !a ? (
          <Skeleton rows={2} />
        ) : (
          <SlotPicker
            today={a.today}
            lastDate={a.lastDate}
            date={date || a.today}
            slots={a.fixed.slots}
            timezone={a.timezone}
            closed={a.fixed.closed && t(`why_${a.fixed.closed}`)}
            loading={times.isPlaceholderData}
            value={startAt}
            onDate={(d) => {
              setDate(d);
              setStartAt('');
            }}
            onPick={setStartAt}
          />
        ))}
      <FormError error={save.error} />
      <Button
        type="submit"
        className="w-full"
        busy={save.busy}
        disabled={!services.length || (later && !startAt)}
      >
        {t('add')}
      </Button>
    </form>
  );
}
export function WalkInDialog({
  board,
  open,
  onClose,
}: {
  board: BoardView;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useT();
  return (
    <Modal title={t('addWalkIn')} open={open} onClose={onClose}>
      {board.branch.bookable === 'NOT_LISTED' ? (
        <Alert>{t('why_NOT_LISTED')}</Alert>
      ) : (
        <Form board={board} onDone={onClose} />
      )}
    </Modal>
  );
}
