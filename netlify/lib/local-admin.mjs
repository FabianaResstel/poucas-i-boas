// Shared admin check for the 6 dashboard functions.
//
// Normally this is just Netlify Identity's getUser(). For the hand check on
// localhost ONLY, a fake "local test admin" is returned when ALL four checks pass:
//   1. LOCAL_DEV_ADMIN is exactly "true" (typed only in the PowerShell window
//      that starts Netlify Dev; never saved in a file);
//   2. NETLIFY_DEV is "true" (set only by Netlify Dev on this computer);
//   3. the function's deploy context is "dev" (the live site is "production");
//   4. the request address is localhost / 127.0.0.1 / ::1.
// On the live site checks 2, 3 and 4 always fail, so this can never turn on there.
import { getUser as getIdentityUser } from '@netlify/identity'

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

export const LOCAL_DEV_ADMIN_USER = Object.freeze({
  id: 'local-dev-admin',
  email: 'admin-local@localhost',
  name: 'Administradora local (teste)',
  roles: Object.freeze(['admin']),
  localDevAdmin: true,
})

function deployContext(context) {
  return context?.deploy?.context ?? globalThis.Netlify?.context?.deploy?.context
}

export function isLocalDevAdminEnabled({ request, context, env = process.env } = {}) {
  if (env?.LOCAL_DEV_ADMIN !== 'true') return false
  if (env?.NETLIFY_DEV !== 'true') return false
  if (deployContext(context) !== 'dev') return false
  let hostname
  try {
    hostname = new URL(request.url).hostname
  } catch {
    return false
  }
  return LOCAL_HOSTNAMES.has(hostname)
}

// Returns a getUser() for this one request.
export function dashboardUserGetter(request, context, {
  env = process.env,
  getUser = getIdentityUser,
} = {}) {
  return async () => {
    if (isLocalDevAdminEnabled({ request, context, env })) return LOCAL_DEV_ADMIN_USER
    return getUser()
  }
}
