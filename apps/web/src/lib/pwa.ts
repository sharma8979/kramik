'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';

const BUILD = process.env.NEXT_PUBLIC_BUILD;
const HOUR = 3_600_000;
const supported = () => typeof navigator !== 'undefined' && 'serviceWorker' in navigator;

/** The build number of the version that is active now. */
const activeBuild = () =>
  new Promise<string | null>((resolve) => {
    const worker = navigator.serviceWorker.controller;
    if (!worker) return resolve(null);
    const { port1, port2 } = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 3000);
    port1.onmessage = (e) => {
      clearTimeout(timer);
      resolve(String(e.data));
    };
    worker.postMessage('build', [port2]);
  });

/** True once a newer version is on the server than the one in this tab. It never reloads by itself. */
export function useNewVersion() {
  const [newer, setNewer] = useState(false);
  useEffect(() => {
    if (!supported()) return;
    const box = navigator.serviceWorker;
    const compare = () =>
      void activeBuild().then((b) => {
        if (b && BUILD && !b.startsWith('__') && b !== BUILD) setNewer(true);
      });
    let reg: ServiceWorkerRegistration | undefined;
    // A waiting-room screen or the shop's queue can stay open for weeks.
    const look = () => {
      if (document.visibilityState === 'visible') reg?.update().catch(() => undefined);
    };
    box.addEventListener('controllerchange', compare);
    box
      .register('/sw.js')
      .then((r) => {
        reg = r;
        compare();
      })
      .catch(() => undefined);
    const timer = setInterval(look, HOUR);
    document.addEventListener('visibilitychange', look);
    return () => {
      clearInterval(timer);
      box.removeEventListener('controllerchange', compare);
      document.removeEventListener('visibilitychange', look);
    };
  }, []);
  return newer;
}
/** The stored offline page has a language of its own. */
export const languageChanged = () => {
  if (supported()) navigator.serviceWorker.controller?.postMessage('language');
};

interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let offer: InstallEvent | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());
if (typeof window !== 'undefined') {
  // The browser asks once, early. Keep its question until the person presses the button.
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    offer = e as InstallEvent;
    tell();
  });
  addEventListener('appinstalled', () => {
    offer = null;
    tell();
  });
}
/** `button`: the browser can install now. `ios` and `menu`: only through its own menu. `no`: not possible, or done. */
export type InstallWay = 'button' | 'ios' | 'menu' | 'no';
const way = (): InstallWay => {
  if (matchMedia('(display-mode: standalone)').matches) return 'no';
  const apple = (navigator as { standalone?: boolean }).standalone;
  if (apple !== undefined) return apple ? 'no' : 'ios';
  if (offer) return 'button';
  return 'onbeforeinstallprompt' in window ? 'menu' : 'no';
};
export const useInstall = () => ({
  way: useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    way,
    () => 'no' as const,
  ),
  install: async () => {
    const asked = offer;
    if (!asked) return;
    offer = null;
    await asked.prompt();
    await asked.userChoice;
    tell();
  },
});
