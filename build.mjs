// build.mjs — esbuild bundler for mindscape plugin
import * as esbuild from 'esbuild';
import { argv } from 'process';

const watch = argv.includes('--watch');

const ctx = await esbuild.context({
  entryPoints: ['dashboard/src/index.js'],
  bundle: true,
  outfile: 'dashboard/dist/index.js',
  format: 'iife',
  globalName: '_mindscape_unused',
  platform: 'browser',
  target: ['es2020'],
  define: {
    'process.env.NODE_ENV': '"production"',
  },
  minify: false,
  sourcemap: false,
  logLevel: 'info',
});

if (watch) {
  await ctx.watch();
  console.log('Watching for changes...');
} else {
  await ctx.rebuild();
  await ctx.dispose();
  console.log('Build complete → dashboard/dist/index.js');
}
