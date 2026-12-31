/** Server only. True when the page may read codes from the local simulator, which never sends an SMS. */
export const showDevInbox = () =>
  process.env.NODE_ENV !== 'production' || process.env.KRAMIK_DEV_INBOX === '1';
