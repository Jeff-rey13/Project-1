// A tiny browser stand-in for app.request: keeps cookies and sends the
// Origin and CSRF header the way the admin page does.
export function browser(app, origin = 'http://localhost:8787') {
  const jar = new Map()
  let csrf = null

  async function request(method, path, body, extraHeaders = {}) {
    const headers = { ...extraHeaders }
    if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ')
    if (method !== 'GET') {
      if (origin) headers.Origin = origin
      if (csrf) headers['X-CSRF-Token'] = csrf
    }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
    for (const sc of res.headers.getSetCookie()) {
      const [pair, ...attrs] = sc.split(';')
      const i = pair.indexOf('=')
      const name = pair.slice(0, i).trim(), value = pair.slice(i + 1).trim()
      const expired = attrs.some(a => /max-age=0/i.test(a)) || !value
      if (expired) jar.delete(name); else jar.set(name, value)
    }
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text()
    if (data?.csrfToken) csrf = data.csrfToken
    return { status: res.status, body: data, headers: res.headers }
  }

  return {
    jar,
    get csrf() { return csrf },
    set csrf(v) { csrf = v },
    get: (p, h) => request('GET', p, undefined, h),
    post: (p, b, h) => request('POST', p, b ?? {}, h),
    del: (p, h) => request('DELETE', p, undefined, h),
    async signIn(email, password) {
      await request('GET', '/api/auth/csrf')
      return request('POST', '/api/auth/sign-in', { email, password })
    },
  }
}
