// react-old.js — build-time alias target for `import React from 'react'` on the
// OLD (deprecated) dashboard build. The legacy host never ships an npm 'react'
// package; it exposes React + hooks as window.__HERMES_PLUGIN_SDK__.React /
// .hooks instead. esbuild's `alias` option remaps the bare 'react' specifier
// to this file ONLY for the old-target build (see build.mjs); the new
// Desktop-SDK target marks 'react' external and resolves the real npm
// package at runtime instead, so this file is never bundled into it.
const SDK = (typeof window !== 'undefined' && window.__HERMES_PLUGIN_SDK__) || null;
const React = SDK ? SDK.React : null;
const hooks = SDK ? SDK.hooks : {};

export default React;
export const useState = hooks.useState;
export const useEffect = hooks.useEffect;
export const useCallback = hooks.useCallback;
export const useMemo = hooks.useMemo;
export const useRef = hooks.useRef;
