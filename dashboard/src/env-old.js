// env-old.js — build-time alias target for the virtual 'plugin-env' specifier
// on the OLD (deprecated) dashboard build.
//
// request(): a bare fetch() with the legacy bearer-token Authorization
// header the old backend expects (window.__HERMES_SESSION_TOKEN__).
// notify(): no toast system exists in the old Dashboard, so this falls
// back to a plain window.alert() -- same UX as the plugin originally had
// before the new-target host.notify() port.
//
// See build.mjs (alias) and desktop-plugin/env-new.js (the new-target twin).
export async function request(url, opts = {}) {
  const token = (typeof window !== 'undefined' && window.__HERMES_SESSION_TOKEN__) || '';
  return fetch(url, {
    ...opts,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(opts.headers || {}),
    },
  });
}

export function notify({ message }) {
  if (typeof window !== 'undefined') window.alert(message);
}
