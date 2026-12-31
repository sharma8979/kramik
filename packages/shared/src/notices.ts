/**
 * Every message people receive, in both languages. No dependencies, so the browser and the worker word them alike.
 * They never contain a PIN, a service name or a reason for a visit.
 */
type Words = readonly [title: string, body: string];
const TEXT = {
  BOOKING_CONFIRMED: {
    en: ['You are booked', '{shop}: token {token}. Follow your turn on the booking page.'],
    hi: ['आपकी बुकिंग हो गई', '{shop}: टोकन {token}। बुकिंग पेज पर अपनी बारी देखते रहें।'],
  },
  REMINDER: {
    en: [
      'About {minutes} minutes to go',
      '{shop}: expected around {time}. This is an estimate and can change.',
    ],
    hi: ['लगभग {minutes} मिनट बाकी', '{shop}: समय करीब {time}। यह अनुमान है और बदल सकता है।'],
  },
  DELAYED: {
    en: ['Running later than planned', '{shop}: now expected around {time}. No need to hurry.'],
    hi: ['तय समय से देर हो रही है', '{shop}: अब करीब {time} की उम्मीद है। जल्दी करने की ज़रूरत नहीं।'],
  },
  YOUR_TURN: {
    en: ['It is your turn', '{shop}: token {token}. Please come in by {time}.'],
    hi: ['आपकी बारी आ गई', '{shop}: टोकन {token}। कृपया {time} तक आ जाएँ।'],
  },
  GRACE_ENDING: {
    en: [
      'Your place is held for 2 more minutes',
      '{shop}: arrive by {time}, or ask for more time on the booking page.',
    ],
    hi: ['आपकी जगह 2 मिनट और रुकी है', '{shop}: {time} तक पहुँचें, या बुकिंग पेज पर और समय माँगें।'],
  },
  RESCHEDULED: {
    en: ['Your appointment moved', '{shop}: the new time is {time}.'],
    hi: ['आपकी अपॉइंटमेंट बदल गई', '{shop}: नया समय {time} है।'],
  },
  CANCELLED: {
    en: [
      'Your booking was cancelled',
      '{shop}: token {token} is no longer booked. You can book again any time.',
    ],
    hi: ['आपकी बुकिंग रद्द हो गई', '{shop}: टोकन {token} अब बुक नहीं है। आप कभी भी फिर बुक कर सकते हैं।'],
  },
  NO_SHOW: {
    en: [
      'You missed your turn',
      '{shop}: we could not find you after calling token {token}. You can book again.',
    ],
    hi: ['आपकी बारी निकल गई', '{shop}: टोकन {token} बुलाने पर आप नहीं मिले। आप फिर बुक कर सकते हैं।'],
  },
  EARLIER_OFFER: {
    en: ['An earlier time is free', '{shop}: {time}. Accept it by {until}, or keep the time you have.'],
    hi: ['पहले का समय खाली है', '{shop}: {time}। {until} तक स्वीकार करें, या अपना समय बनाए रखें।'],
  },
  STARTED: {
    en: ['Your service has started', '{shop}: started at {time}.'],
    hi: ['आपकी सेवा शुरू हो गई', '{shop}: {time} पर शुरू हुई।'],
  },
  STARTED_WITHOUT_PIN: {
    en: [
      'Started without your PIN',
      '{shop}: staff started at {time} without a PIN and gave a reason. Not you? Tell the shop.',
    ],
    hi: [
      'आपके PIN के बिना शुरू हुई',
      '{shop}: स्टाफ़ ने {time} पर कारण बताकर बिना PIN शुरू किया। आप नहीं थे? दुकान को बताएँ।',
    ],
  },
  COMPLETED: {
    en: ['All done', '{shop}: finished at {time}. Thank you for coming.'],
    hi: ['सेवा पूरी हुई', '{shop}: {time} पर पूरी हुई। आने के लिए धन्यवाद।'],
  },
  JOB_RECEIVED: {
    en: ['We have received it', '{shop}: job {token}. Expected to be ready around {time}.'],
    hi: ['हमें मिल गया', '{shop}: जॉब {token}। करीब {time} तक तैयार होने की उम्मीद है।'],
  },
  JOB_QUOTE: {
    en: ['Please check a price', '{shop}: {amount} for job {token}. Work waits until you agree.'],
    hi: ['कृपया एक कीमत देखें', '{shop}: जॉब {token} के लिए {amount}। आपकी सहमति तक काम रुका रहेगा।'],
  },
  JOB_DELAYED: {
    en: ['Your job will take longer', '{shop}: job {token} is now expected around {time}.'],
    hi: ['आपके काम में ज़्यादा समय लगेगा', '{shop}: जॉब {token} अब करीब {time} तक तैयार होगा।'],
  },
  JOB_READY: {
    en: [
      'Ready to collect',
      '{shop}: job {token} is ready. Show the PIN on your booking page when you collect it.',
    ],
    hi: ['ले जाने के लिए तैयार', '{shop}: जॉब {token} तैयार है। लेते समय बुकिंग पेज का PIN दिखाएँ।'],
  },
  JOB_COLLECTED: {
    en: ['Collected', '{shop}: job {token} was handed over at {time}. Not you? Tell the shop now.'],
    hi: ['सौंप दिया गया', '{shop}: जॉब {token} {time} पर सौंपा गया। आप नहीं थे? अभी दुकान को बताएँ।'],
  },
} as const satisfies Record<string, { en: Words; hi: Words }>;

export type NoticeType = keyof typeof TEXT;
export const NOTICE_TYPES = Object.keys(TEXT) as [NoticeType, ...NoticeType[]];
/** What a message is about. Times are ISO strings, shown in the shop's time zone. */
export type NoticeData = Record<string, string | number | null>;

/**
 * How far a message travels. "urgent" also goes by SMS when push cannot reach the person and they agreed to SMS;
 * "app" stays in the inbox because the person has just done it themselves.
 */
const REACH = {
  BOOKING_CONFIRMED: 'app',
  REMINDER: 'urgent',
  DELAYED: 'normal',
  YOUR_TURN: 'urgent',
  GRACE_ENDING: 'urgent',
  RESCHEDULED: 'urgent',
  CANCELLED: 'urgent',
  NO_SHOW: 'normal',
  EARLIER_OFFER: 'urgent',
  STARTED: 'app',
  STARTED_WITHOUT_PIN: 'urgent',
  COMPLETED: 'normal',
  JOB_RECEIVED: 'normal',
  JOB_QUOTE: 'urgent',
  JOB_DELAYED: 'normal',
  JOB_READY: 'urgent',
  JOB_COLLECTED: 'urgent',
} as const satisfies Record<NoticeType, 'app' | 'normal' | 'urgent'>;
export const reachOf = (t: NoticeType): 'app' | 'normal' | 'urgent' => REACH[t];

/**
 * `outside` is for lock screens and SMS. For health services it leaves out the shop, because its name alone can
 * tell others something private.
 */
export function noticeText(type: NoticeType, lang: 'en' | 'hi', data: NoticeData, outside = false) {
  const zone = String(data.timezone ?? 'Asia/Kolkata');
  const time = (v: unknown) =>
    typeof v === 'string'
      ? new Intl.DateTimeFormat(lang === 'hi' ? 'hi-IN' : 'en-IN', {
          timeZone: zone,
          hour: 'numeric',
          minute: '2-digit',
          ...(data.withDate ? { day: 'numeric', month: 'short' } : {}),
        }).format(new Date(v))
      : '';
  const values: Record<string, string> = {
    shop:
      outside && data.discreet
        ? lang === 'hi'
          ? `बुकिंग ${data.reference}`
          : `Booking ${data.reference}`
        : String(data.shop ?? ''),
    token: String(data.token ?? ''),
    minutes: String(data.minutes ?? ''),
    time: time(data.time),
    until: time(data.until),
    amount:
      typeof data.amountMinor === 'number'
        ? `₹${(data.amountMinor / 100).toLocaleString('en-IN', { minimumFractionDigits: data.amountMinor % 100 ? 2 : 0 })}`
        : '',
  };
  const [title, body] = TEXT[type][lang];
  const fill = (s: string) => s.replace(/\{(\w+)\}/g, (_, k: string) => values[k] ?? '');
  return { title: fill(title), body: fill(body) };
}
