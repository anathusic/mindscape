// env-new.js — build-time alias target for the virtual 'plugin-env' specifier
// on the NEW Desktop/Webapp Plugin SDK build.
//
// request(): cookie-session fetch (credentials: 'include') -- the new app's
// auth model, replacing the old bearer-token header which no longer applies.
// notify(): routes through the host's toast system instead of a blocking
// window.alert() (same pattern used everywhere else in this port).
//
// See build.mjs (alias) and dashboard/src/env-old.js (the old-target twin).
import { host } from '@hermes/plugin-sdk'

export async function request(url, opts = {}) {
  return fetch(url, { credentials: 'include', ...opts })
}

export function notify({ kind, message }) {
  host.notify({ kind, message })
}
