import { createError, getRequestURL } from 'h3'

import { parseDeploymentCapabilities } from '../utils/deploymentCapabilities'

const APP_LOGIN_PATH =
  /^\/(?:auth\/entra\/(?:login|callback|logout)|api\/_auth\/(?:session|refresh))\/?$/u
const SESSION_PATH = /^\/api\/_auth\/session\/?$/u

export default defineEventHandler((event) => {
  const pathname = getRequestURL(event).pathname
  const capabilities = APP_LOGIN_PATH.test(pathname)
    ? parseDeploymentCapabilities(useRuntimeConfig(event))
    : null
  const loginDisabled = capabilities !== null && !capabilities.applicationLoginRequired
  const sessionQuery = event.method === 'GET' && SESSION_PATH.test(pathname)
  if (loginDisabled && !sessionQuery) {
    throw createError({
      statusCode: capabilities.mode === 'invalid' ? 503 : 403,
      message:
        capabilities.mode === 'invalid'
          ? 'Deployment configuration is invalid'
          : 'Application login is unavailable',
    })
  }
  // The OIDC client asks for the session on every mount, including the recovery page.
  return loginDisabled && sessionQuery ? {} : undefined
})
