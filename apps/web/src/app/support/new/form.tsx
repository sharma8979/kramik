'use client';
import type { BookingListItem, BookingView, ComplaintView, Page } from '@kramik/shared';
import { COMPLAINT_CATEGORIES } from '@kramik/shared/values';
import { useQuery } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useState } from 'react';
import { PartyGate } from '@/components/booking/party-gate';
import { useT } from '@/components/providers';
import { Alert, Button, Failure, Select, Skeleton, TextArea } from '@/components/ui';
import { api } from '@/lib/api';
import { dateTime } from '@/lib/format';
import { useParty, useSave } from '@/lib/hooks';

/** These go to the shop as well, because it has to answer for the visit. */
const WITH_SHOP: readonly string[] = [
  'REFUND',
  'PAYMENT',
  'SERVICE',
  'WRONG_COMPLETION',
  'NOT_SERVED',
  'WRONG_PRICE',
];
interface Choice {
  id: string;
  shop: string;
  at: string;
  reference: string;
}
function Form() {
  const asked = useSearchParams().get('booking');
  const bookings = useQuery({
    queryKey: ['bookings', 'for-support', asked],
    queryFn: async (): Promise<Choice[]> => {
      const [now, past] = await Promise.all(
        ['active', 'past'].map((s) => api<Page<BookingListItem>>(`/me/bookings?scope=${s}&limit=20`)),
      );
      const list = [...now!.items, ...past!.items].map((b) => ({
        id: b.id,
        shop: b.businessName,
        at: b.scheduledStart ?? b.createdAt,
        reference: b.reference,
      }));
      if (!asked || list.some((b) => b.id === asked)) return list;
      // An older visit than the lists above reach.
      const { id, shop, reference, track, events } = await api<BookingView>(`/bookings/${asked}`);
      return [
        { id, shop: shop.businessName, at: track.scheduledStart ?? events[0]?.at ?? track.now, reference },
        ...list,
      ];
    },
  });
  // Which booking it is about must not be lost silently, so nothing can be sent until the list is there.
  if (!bookings.data)
    return bookings.isError ? (
      <Failure error={bookings.error} retry={() => void bookings.refetch()} />
    ) : (
      <Skeleton rows={4} />
    );
  return <Fields bookings={bookings.data} />;
}
function Fields({ bookings }: { bookings: Choice[] }) {
  const { t, lang, err } = useT();
  const router = useRouter();
  const params = useSearchParams();
  const { me } = useParty();
  const asked = params.get('booking');
  const [booking, setBooking] = useState(bookings.find((b) => b.id === asked)?.id ?? '');
  const [category, setCategory] = useState<string>(
    COMPLAINT_CATEGORIES.find((c) => c === params.get('about')) ?? (booking ? 'SERVICE' : 'WRONG_LISTING'),
  );
  const business = params.get('business');
  const save = useSave<ComplaintView>((c) => router.replace(`/support/${c.id}`));
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        save.save('/complaints', {
          category,
          message: String(new FormData(e.currentTarget).get('message')).trim(),
          bookingId: booking || null,
          businessId: booking ? null : business,
        });
      }}
    >
      <Select label={t('caseCategory')} value={category} onChange={(e) => setCategory(e.target.value)}>
        {COMPLAINT_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {t(`caseAbout_${c}`)}
          </option>
        ))}
      </Select>
      <Select
        label={t('caseBooking')}
        hint={me ? t('optional') : undefined}
        value={booking}
        onChange={(e) => setBooking(e.target.value)}
        error={save.fieldError('bookingId')}
      >
        <option value="">{t('caseNoBooking')}</option>
        {bookings.map((b) => (
          <option key={b.id} value={b.id}>
            {b.shop}, {dateTime(b.at, lang, 'date')} · {b.reference}
          </option>
        ))}
      </Select>
      <TextArea
        name="message"
        label={t('caseMessage')}
        rows={6}
        required
        minLength={10}
        maxLength={2000}
        error={save.fieldError('message')}
      />
      <p className="text-sm text-muted-strong">
        {t(booking && WITH_SHOP.includes(category) ? 'caseShared' : 'casePrivate')} {t('caseNoSecrets')}
      </p>
      {save.formError && <Alert>{err(save.formError)}</Alert>}
      <Button type="submit" busy={save.busy}>
        {t('caseSend')}
      </Button>
    </form>
  );
}
export function NewCase({ showDevInbox }: { showDevInbox: boolean }) {
  const { t } = useT();
  const params = useSearchParams();
  return (
    <>
      <h1 className="mb-6 text-3xl font-medium tracking-tight">{t('supportWrite')}</h1>
      <PartyGate next={`/support/new?${params}`} showDevInbox={showDevInbox}>
        <Form />
      </PartyGate>
    </>
  );
}
