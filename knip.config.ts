import { defineKnipConfig } from '@visorian/code-standards/knip'

export default defineKnipConfig({
  // Static stylesheet loaded via <link> in nuxt.config.ts (app.head.link) and
  // public/log-analytics-redirect.html.
  entry: ['public/styles/design-tokens.css'],
  // Used by tests/unit/firewall-export-command.test.ts; supplied by the host environment.
  ignoreBinaries: ['pwsh'],
  // @iconify-json/lucide supplies the i-lucide-* icons bundled by @nuxt/icon.
  // @vueuse/core resolves transitively through @nuxt/ui's own install.
  // buffer and process are browser polyfills imported by app/plugins/node-polyfills.client.ts
  // and aliased in nuxt.config.ts (Knip treats their bare specifiers as Node built-ins).
  // vue-tsc is invoked by `nuxt typecheck` and `typescript.typeCheck`.
  ignoreDependencies: ['@iconify-json/lucide', '@vueuse/core', 'buffer', 'process', 'vue-tsc'],
})
