// build.mjs — esbuild bundler for the mindscape plugin.
//
// Single source (dashboard/src/mindscape-page.js) bundled into TWO targets:
//   1. OLD (deprecated dashboard): dashboard/dist/index.js, IIFE format.
//      'react' and 'plugin-env' are aliased to small shim files that forward
//      to window.__HERMES_PLUGIN_SDK__ (the legacy host never ships an npm
//      'react' package, or a request()/notify() helper of its own to
//      import). CSS for this target ships separately via the manifest.json
//      "css" entry (dashboard/dist/style.css), untouched by this build.
//   2. NEW (Desktop/Webapp Plugin SDK): desktop-plugin/plugin.js, ESM format.
//      'react' and '@hermes/plugin-sdk' are external (resolved by the host
//      at runtime); 'plugin-env' is aliased to a plain fetch()/host.notify()
//      based shim. CSS for this target is inlined via desktop-plugin/entry.js
//      (MINDSCAPE_CSS, injected in register()).
//
// Never edit dashboard/dist/index.js or desktop-plugin/plugin.js by hand --
// both are generated here. Run `node build.mjs` (or --watch) after changing
// dashboard/src/mindscape-page.js, dashboard/src/index.js or
// desktop-plugin/entry.js.
import * as esbuild from 'esbuild';
import { argv } from 'process';

const watch = argv.includes('--watch');

const oldCtx = await esbuild.context({
  entryPoints: ['dashboard/src/index.js'],
  bundle: true,
  outfile: 'dashboard/dist/index.js',
  format: 'iife',
  globalName: '_mindscape_unused',
  platform: 'browser',
  target: ['es2020'],
  alias: {
    'react': './dashboard/src/react-old.js',
    'plugin-env': './dashboard/src/env-old.js',
  },
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  minify: false,
  sourcemap: false,
  logLevel: 'info',
});

const newCtx = await esbuild.context({
  entryPoints: ['desktop-plugin/entry.js'],
  bundle: true,
  outfile: 'desktop-plugin/plugin.js',
  format: 'esm',
  platform: 'browser',
  target: ['es2020'],
  external: ['react', '@hermes/plugin-sdk'],
  alias: {
    'plugin-env': './desktop-plugin/env-new.js',
  },
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  minify: false,
  sourcemap: false,
  logLevel: 'info',
});

if (watch) {
  await oldCtx.watch();
  await newCtx.watch();
  console.log('Watching for changes (old + new targets)...');
} else {
  await oldCtx.rebuild();
  await oldCtx.dispose();
  await newCtx.rebuild();
  await newCtx.dispose();
  console.log('Build complete -> dashboard/dist/index.js + desktop-plugin/plugin.js');
}
