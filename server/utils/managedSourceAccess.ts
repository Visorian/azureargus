import { createError } from 'h3'
import type { UserSession } from 'nuxt-oidc-auth/runtime/types.js'

export function requireOperatorRole(role: string, claims: UserSession['claims']): void {
  if (role === '') {
    return
  }
  const roles = claims?.['roles']
  if (
    typeof role !== 'string' ||
    !role.trim() ||
    !Array.isArray(roles) ||
    !roles.includes(role.trim())
  ) {
    throw createError({ statusCode: 403, message: 'Operator access is required' })
  }
}
