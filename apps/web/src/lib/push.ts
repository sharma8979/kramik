import type { NoticeSettings } from '@kramik/shared';
import { api } from './api';

const ID = 'kramik-push';
/** The server's id for this browser's subscription, so it can be ended from here. */
const remembered = () => {
  try {
    return localStorage.getItem(ID);
  } catch {
    return null;
  }
};
const remember = (id: string | null) => {
  try {
    if (id) localStorage.setItem(ID, id);
    else localStorage.removeItem(ID);
  } catch {
    // Private windows may refuse; the subscription still works.
  }
};
export type PushState = 'on' | 'off' | 'denied' | 'unsupported';
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function pushState(s: NoticeSettings): Promise<PushState> {
  if (s.simulated.push) return remembered() && s.devices > 0 ? 'on' : 'off';
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.getRegistration();
  return (await reg?.pushManager.getSubscription()) && remembered() && s.devices > 0 ? 'on' : 'off';
}
/** Asks for permission only here, after a tap. */
export async function turnOnPush(s: NoticeSettings): Promise<PushState> {
  let body: unknown;
  if (s.simulated.push)
    body = {
      endpoint: `https://push.invalid/${crypto.randomUUID()}`,
      keys: { p256dh: 'simulated', auth: 'simulated' },
    };
  else {
    if (!supported() || !s.pushKey) return 'unsupported';
    if ((await Notification.requestPermission()) !== 'granted') return 'denied';
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const key = Uint8Array.from(atob(s.pushKey.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
      c.charCodeAt(0),
    );
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const { endpoint, keys } = sub.toJSON();
    body = { endpoint, keys: { p256dh: keys?.p256dh, auth: keys?.auth } };
  }
  const { id } = await api<{ id: string }>('/push-subscriptions', 'POST', body);
  remember(id);
  return 'on';
}
/** Also used on signing out, so the next person at this browser does not get someone else's messages. */
export async function turnOffPush() {
  const id = remembered();
  if (id) await api(`/push-subscriptions/${id}`, 'DELETE').catch(() => undefined);
  remember(null);
  if (!supported()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  await (await reg?.pushManager.getSubscription())?.unsubscribe();
}
