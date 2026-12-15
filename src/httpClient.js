import fs from 'node:fs';

function domainMatches(cookieDomain, hostname) {
  const host = String(hostname || '').toLowerCase();
  const dom = String(cookieDomain || '').toLowerCase();
  if (!dom || !host) return false;
  if (dom.startsWith('.')) {
    const bare = dom.slice(1);
    return host === bare || host.endsWith(dom);
  }
  return host === dom;
}

function pathMatches(cookiePath, requestPath) {
  const cp = cookiePath || '/';
  const rp = requestPath || '/';
  if (cp === '/') return true;
  if (rp === cp) return true;
  if (rp.startsWith(cp)) {
    return cp.endsWith('/') || rp[cp.length] === '/';
  }
  return false;
}

function normalizeSameSite(val) {
  const lower = String(val || '').trim().toLowerCase();
  if (lower === 'strict') return 'Strict';
  if (lower === 'none') return 'None';
  return 'Lax';
}

function parseSetCookieHeader(setCookieStr, requestUrl) {
  const parts = String(setCookieStr || '').split(';').map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const eqIdx = parts[0].indexOf('=');
  if (eqIdx <= 0) return null;

  const name = parts[0].slice(0, eqIdx).trim();
  const value = parts[0].slice(eqIdx + 1).trim();
  const parsedUrl = new URL(requestUrl);

  const cookie = {
    name,
    value,
    domain: parsedUrl.hostname,
    path: '/',
    expires: -1,
    httpOnly: false,
    secure: false,
    sameSite: 'Lax',
  };

  for (let i = 1; i < parts.length; i += 1) {
    const attr = parts[i];
    const idx = attr.indexOf('=');
    const key = (idx === -1 ? attr : attr.slice(0, idx)).trim().toLowerCase();
    const val = idx === -1 ? '' : attr.slice(idx + 1).trim();

    if (key === 'domain' && val) {
      cookie.domain = val.startsWith('.') ? val.toLowerCase() : `.${val.toLowerCase()}`;
    } else if (key === 'path' && val) {
      cookie.path = val;
    } else if (key === 'expires' && val) {
      const ms = Date.parse(val);
      if (Number.isFinite(ms)) cookie.expires = ms / 1000;
    } else if (key === 'max-age' && val) {
      const sec = Number(val);
      if (Number.isFinite(sec)) cookie.expires = Math.floor(Date.now() / 1000) + sec;
    } else if (key === 'httponly') {
      cookie.httpOnly = true;
    } else if (key === 'secure') {
      cookie.secure = true;
    } else if (key === 'samesite' && val) {
      cookie.sameSite = normalizeSameSite(val);
    }
  }

  return cookie;
}

/**
 * Cliente HTTP ligero compatible con la interfaz `context.request.get(...)` de Playwright.
 * Permite escanear AcademicoMax UNC y descargar archivos usando `storage-state.json`
 * sin necesidad de abrir Chromium cuando ASP.NET_SessionId sigue activo.
 */
export function createHttpContextFromStorageState(storageStatePath) {
  const raw = fs.readFileSync(storageStatePath, 'utf8');
  const state = JSON.parse(raw);
  const cookies = Array.isArray(state.cookies) ? [...state.cookies] : [];
  let cookiesChanged = false;

  function getCookieHeader(urlStr) {
    const parsed = new URL(urlStr);
    const nowSec = Date.now() / 1000;
    const isHttps = parsed.protocol === 'https:';

    const matched = cookies.filter((c) => {
      if (c.expires && c.expires > 0 && c.expires < nowSec) return false;
      if (c.secure && !isHttps) return false;
      return domainMatches(c.domain, parsed.hostname) && pathMatches(c.path, parsed.pathname);
    });

    // Prefer more specific path/domain first
    matched.sort((a, b) => (b.path?.length || 0) - (a.path?.length || 0));

    const seen = new Set();
    const pairs = [];
    for (const c of matched) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      pairs.push(`${c.name}=${c.value}`);
    }
    return pairs.join('; ');
  }

  function applySetCookies(res, requestUrl) {
    const setCookies = typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : (res.headers.get('set-cookie') ? [res.headers.get('set-cookie')] : []);

    for (const rawHeader of setCookies) {
      const parsed = parseSetCookieHeader(rawHeader, requestUrl);
      if (!parsed) continue;
      if (!/google\.com|unc\.edu\.pe/i.test(parsed.domain)) continue;

      const idx = cookies.findIndex(
        (c) =>
          c.name === parsed.name &&
          String(c.domain).toLowerCase() === String(parsed.domain).toLowerCase() &&
          (c.path || '/') === (parsed.path || '/'),
      );

      if (parsed.expires > 0 && parsed.expires < Date.now() / 1000) {
        if (idx !== -1) {
          cookies.splice(idx, 1);
          cookiesChanged = true;
        }
      } else if (idx !== -1) {
        if (cookies[idx].value !== parsed.value || cookies[idx].expires !== parsed.expires) {
          cookies[idx] = parsed;
          cookiesChanged = true;
        }
      } else {
        cookies.push(parsed);
        cookiesChanged = true;
      }
    }
  }

  async function requestGet(url, options = {}) {
    const maxRedirects = options.maxRedirects ?? 10;
    const timeoutMs = options.timeout ?? 45_000;
    let currentUrl = url;
    let redirects = 0;

    while (true) {
      const headers = new Headers(options.headers || {});
      if (!headers.has('user-agent')) {
        headers.set(
          'user-agent',
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        );
      }

      const cookieHeader = getCookieHeader(currentUrl);
      if (cookieHeader) {
        headers.set('cookie', cookieHeader);
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error(`Timeout (${timeoutMs}ms) en ${currentUrl}`)), timeoutMs);

      let res;
      try {
        res = await fetch(currentUrl, {
          method: 'GET',
          headers,
          redirect: 'manual',
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }

      applySetCookies(res, currentUrl);

      const isRedirect = [301, 302, 303, 307, 308].includes(res.status);
      const location = res.headers.get('location');

      if (isRedirect && location && redirects < maxRedirects) {
        // Consume body to free socket
        await res.arrayBuffer().catch(() => {});
        currentUrl = new URL(location, currentUrl).href;
        redirects += 1;
        continue;
      }

      const arrayBuf = await res.arrayBuffer();
      const bodyBuf = Buffer.from(arrayBuf);
      const headersObj = {};
      res.headers.forEach((val, key) => {
        headersObj[key.toLowerCase()] = val;
      });

      return {
        status: () => res.status,
        ok: () => res.status >= 200 && res.status < 300,
        headers: () => headersObj,
        url: () => currentUrl,
        text: async () => bodyBuf.toString('utf8'),
        body: async () => bodyBuf,
      };
    }
  }

  const context = {
    request: {
      get: requestGet,
    },
    hasChanges: () => cookiesChanged,
    saveIfChanged: () => {
      if (!cookiesChanged) return false;
      const updated = {
        cookies: cookies.filter((c) => /google\.com|unc\.edu\.pe/i.test(c.domain)),
        origins: (state.origins || []).filter((o) => /google\.com|unc\.edu\.pe/i.test(o.origin)),
      };
      fs.writeFileSync(storageStatePath, JSON.stringify(updated, null, 2), 'utf8');
      return true;
    },
  };

  return context;
}
