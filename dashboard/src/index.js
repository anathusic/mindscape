// index.js -- OLD (deprecated dashboard) entry point. Thin wrapper only;
// all real UI logic lives in ./mindscape-page.js (shared with the new
// Desktop-SDK build, see build.mjs for the two targets + aliases).
// Never edit this file's sibling dashboard/dist/index.js directly -- it is
// build output (run the build script). CSS for this target comes from the
// separately-shipped dashboard/dist/style.css (see manifest.json "css"),
// unrelated to this file.
import { MindscapeApp } from './mindscape-page.js'

if (typeof window !== 'undefined' && window.__HERMES_PLUGIN_SDK__ && window.__HERMES_PLUGINS__) {
  window.__HERMES_PLUGINS__.register("mindscape", MindscapeApp)
} else {
  console.error("[mindscape] __HERMES_PLUGINS__ not available")
}
