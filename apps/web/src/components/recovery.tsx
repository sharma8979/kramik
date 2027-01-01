'use client';
import type { Me, RecoveryView } from '@kramik/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useSave } from '@/lib/hooks';
import { PhoneCode } from './phone-code';
import { useT } from './providers';
import { Alert, Button, Modal, Section } from './ui';

/** An account belongs to a number. This is how it survives losing that number. */
export function NumberAndRecovery({ showDevInbox }: { showDevInbox: boolean }) {
  const { t, lang, err } = useT();
  const qc = useQueryClient();
  const [moving, setMoving] = useState(false);
  const [moved, setMoved] = useState(false);
  const [code, setCode] = useState('');
  const q = useQuery({
    queryKey: ['recovery-code'],
    queryFn: () => api<RecoveryView>('/me/recovery-code'),
  });
  const make = useSave<{ code: string }>((d) => {
    setCode(d.code);
    void qc.invalidateQueries({ queryKey: ['recovery-code'] });
  });
  const madeAt = q.data?.madeAt;
  return (
    <Section id="recovery" title={t('recovery')} note={t('recoveryNote')}>
      <div className="space-y-5">
        <p role="status" className={madeAt ? undefined : 'text-warn-ink'}>
          {q.data &&
            (madeAt ? t('recoveryMade', { date: dateTime(madeAt, lang, 'date') }) : t('recoveryNone'))}
        </p>
        {code && (
          <div className="rounded-xl border border-warn/35 bg-warn-soft p-4 text-warn-ink">
            <p>{t('recoveryKeep')}</p>
            <p
              data-testid="recovery-code"
              className="figures mt-3 text-lg break-words text-ink select-all sm:text-xl"
            >
              {code}
            </p>
          </div>
        )}
        {moved && <p className="text-ok-ink">{t('numberMoved')}</p>}
        {make.error && <Alert>{err(make.error)}</Alert>}
        <div className="flex flex-wrap gap-3">
          <Button variant="secondary" busy={make.busy} onClick={() => make.save('/me/recovery-code')}>
            {t(madeAt ? 'recoveryAgain' : 'recoveryMake')}
          </Button>
          <Button variant="secondary" aria-haspopup="dialog" onClick={() => setMoving(true)}>
            {t('moveNumber')}
          </Button>
        </div>
      </div>
      <Modal title={t('moveNumber')} open={moving} onClose={() => setMoving(false)}>
        <PhoneCode
          purpose="CHANGE_PHONE"
          body={t('moveNumberBody')}
          showDevInbox={showDevInbox}
          onCode={async (v) => {
            qc.setQueryData(['me'], await api<Me>('/me/phone', 'POST', v));
            void qc.invalidateQueries({ queryKey: ['sessions'] });
            setMoved(true);
            setMoving(false);
          }}
        />
      </Modal>
    </Section>
  );
}
