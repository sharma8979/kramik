'use client';
import { useEffect, useRef } from 'react';
import { io } from 'socket.io-client';

type Target =
  | { kind: 'booking' | 'branch'; id: string }
  | { kind: 'shared' | 'display'; token: string }
  | { kind: 'inbox' };

/**
 * Asks the page to load again whenever the server says something changed. The message itself carries no data, so a
 * lost or repeated one cannot show anything wrong. `setLive` hears about the connection; without one, callers poll.
 */
export function useLive(
  target: Target | null,
  reload: () => Promise<unknown>,
  setLive: (live: boolean) => void,
) {
  const run = useRef(reload);
  useEffect(() => {
    run.current = reload;
  });
  const key = target && JSON.stringify(target);
  useEffect(() => {
    if (!key) return;
    const socket = io({ path: '/api/v1/realtime', addTrailingSlash: false });
    let timer: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const load = () => run.current().catch(() => undefined);
    // One change sends several messages. The random part keeps a full waiting room from asking at the same moment.
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void load(), 80 + Math.random() * 300);
    };
    /** The server ends a connection when its session does. Loading over HTTP first renews the session. */
    const again = () => {
      setLive(false);
      clearTimeout(retry);
      retry = setTimeout(
        () => void load().then(() => socket.connect()),
        Math.min(60_000, 1000 * 2 ** failures++),
      );
    };
    socket.on('connect', () =>
      socket.timeout(10_000).emit('watch', JSON.parse(key), (e: Error | null, r?: { ok: boolean }) => {
        if (e || !r?.ok) {
          socket.disconnect();
          return again();
        }
        failures = 0;
        setLive(true);
        soon(); // anything that happened while disconnected
      }),
    );
    socket.on('event', soon);
    socket.on('disconnect', (reason) => {
      setLive(false);
      if (reason === 'io server disconnect') again();
    });
    // The browser knows about a lost network long before the connection times out.
    const offline = () => setLive(false);
    const online = () => {
      socket.disconnect();
      socket.connect();
    };
    addEventListener('offline', offline);
    addEventListener('online', online);
    return () => {
      removeEventListener('offline', offline);
      removeEventListener('online', online);
      clearTimeout(timer);
      clearTimeout(retry);
      socket.removeAllListeners();
      socket.disconnect();
    };
  }, [key, setLive]);
}
/** Live pages still check now and then; without a connection they check often. */
export const pollEvery = (live: boolean) => (live ? 60_000 : 10_000);
