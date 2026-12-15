import { setResponseHeader, setResponseStatus } from 'h3'

import { parseDeploymentCapabilities } from '../utils/deploymentCapabilities'

export default defineEventHandler((event) => {
  setResponseHeader(event, 'cache-control', 'no-store')
  const ready = parseDeploymentCapabilities(useRuntimeConfig(event)).mode !== 'invalid'
  if (!ready) {
    setResponseStatus(event, 503)
  }
  return { ready }
})
