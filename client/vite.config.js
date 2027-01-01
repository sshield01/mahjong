import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import svgr from "vite-plugin-svelte-svgr";

// Svelte 5.64 warns about every legacy-mode construct this app is written in:
// `on:click`, `$:`, `class:`, `<slot>`, `context="module"`, self-closing tags.
// That is a true statement about the code -- moving to runes is real work, and
// worth doing -- but 166 deprecation warnings on every build is how the other
// 25 stop being read, and the accessibility ones among those are the kind worth
// acting on.
//
// So these six are filtered and nothing else is. Anything new the compiler has
// to say still comes through.
const DEPRECATIONS = new Set([
  "event_directive_deprecated",
  "legacy_mode_deprecated",
  "element_invalid_self_closing_tag",
  "class_directive_deprecated",
  "script_context_deprecated",
  "slot_element_deprecated",
]);

export default defineConfig({
  plugins: [
    svelte({
      compilerOptions: {
        warningFilter: (warning) => !DEPRECATIONS.has(warning.code),
      },
    }),
    svgr(),
  ],
  root: "src",
  build: {
    outDir: "../dist",
    emptyOutDir: true,
  },
});
