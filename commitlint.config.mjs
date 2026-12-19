import { defineCommitlintConfig } from '@visorian/code-standards/commitlint'

import commitScopes from './.github/commit-scopes.json' with { type: 'json' }

export default defineCommitlintConfig({
  scopes: commitScopes.scopes,
})
