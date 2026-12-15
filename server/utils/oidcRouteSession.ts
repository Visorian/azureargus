import { createError } from 'h3'
import type { H3Event } from 'h3'
import { requireUserSession } from 'nuxt-oidc-auth/runtime/server/utils/session.js'
import type { UserSession } from 'nuxt-oidc-auth/runtime/types.js'

import { parseDeploymentCapabilities } from './deploymentCapabilities'
import { requireOperatorRole } from './managedSourceAccess'

/** Shared by all fixed-source routes, including stream revalidation. */
export async function requireOidcSession(event: H3Event): Promise<UserSession> {
  const config = useRuntimeConfig(event)
  const capabilities = parseDeploymentCapabilities(config)
  if (!capabilities.applicationLoginRequired) {
    throw createError({
      statusCode: capabilities.mode === 'invalid' ? 503 : 401,
      message: 'Managed session unavailable',
    })
  }
  const session = await requireUserSession(event, { errorBehavior: 'throw' })
  requireOperatorRole(config.requiredOperatorRole, session.claims)
  return session
}
