import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { atomicWrite, normalFile, requireThat } from './data-store.mjs'

const cookieName = 'shd_sync_session'
const lifetime = 30 * 24 * 3600
const loopbackIPs = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\]|\[::ffff:(?:127\.0\.0\.1|7f00:1)\])(?::\d+)?$/i
const cookieFlags = '; Path=/; HttpOnly; SameSite=Lax'
const digest = value => createHash('sha256').update(value).digest()
const same = (a, b) => timingSafeEqual(digest(a), digest(b))

export function directLocal(req) {
  return loopbackIPs.has(req.socket.remoteAddress) && localHost.test(req.headers.host ?? '') &&
    !Object.keys(req.headers).some(k => k === 'forwarded' || k === 'via' || k === 'x-real-ip' ||
      k.startsWith('x-forwarded-') || k.startsWith('tailscale-'))
}

export function checkOrigin(req) {
  requireThat(req.headers['sec-fetch-site'] !== 'cross-site', '请从同步服务页面访问', 403)
  const origin = req.headers.origin
  if (!origin) return
  const allowed = [req.headers.host]
  if (loopbackIPs.has(req.socket.remoteAddress)) allowed.push(req.headers['x-forwarded-host'])
  const url = URL.parse(origin)
  requireThat(url && ['https:', 'http:'].includes(url.protocol) && allowed.includes(url.host), '请求来源不符', 403)
}

export function createAuth(dataDir, options) {
  const configFile = path.join(dataDir, '同步服务配置.json')
  let config
  if (normalFile(configFile)) config = JSON.parse(readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''))
  else {
    config = { password: randomBytes(15).toString('base64url'), sessionSecret: randomBytes(32).toString('hex') }
    atomicWrite(configFile, configFile + '.' + randomUUID() + '.tmp', fd => {
      writeFileSync(fd, JSON.stringify(config, null, 2) + '\n')
    })
  }
  const password = options.password ?? process.env.SYNC_PASSWORD ?? config.password
  requireThat(typeof password === 'string' && password.length > 0 &&
    typeof config.sessionSecret === 'string' && /^[a-f\d]{64}$/i.test(config.sessionSecret), '同步服务配置无效')
  const allow = options.allowLocalNoAuth ?? process.env.ALLOW_LOCAL_NO_AUTH ?? true
  requireThat([true, false, 'true', 'false'].includes(allow), 'ALLOW_LOCAL_NO_AUTH 应为 true 或 false')
  const secret = createHmac('sha256', Buffer.from(config.sessionSecret, 'hex')).update(password).digest()
  const signature = payload => createHmac('sha256', secret).update(payload).digest('base64url')
  function valid(token) {
    if (typeof token !== 'string') return false
    const match = /^(\d{1,12}\.[A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(token)
    return Boolean(match && Number.parseInt(match[1], 10) > Date.now() / 1000 && same(signature(match[1]), match[2]))
  }
  return {
    configFile,
    status(req, acceptBearer = true) {
      const local = directLocal(req)
      const cookie = (req.headers.cookie ?? '').split(';').map(s => s.trim()).find(s => s.startsWith(cookieName + '='))
      const bearer = /^Bearer (\S+)$/i.exec(req.headers.authorization ?? '')?.[1]
      return { local, authenticated: (local && (allow === true || allow === 'true')) ||
        valid(cookie?.slice(cookieName.length + 1)) || (acceptBearer && valid(bearer)) }
    },
    validToken: valid,
    login(input) {
      requireThat(typeof input === 'string' && same(input, password), '访问口令错误', 401)
      const payload = (Math.floor(Date.now() / 1000) + lifetime) + '.' + randomBytes(16).toString('base64url')
      const token = payload + '.' + signature(payload)
      return { token, cookie: cookieName + '=' + token + '; Max-Age=' + lifetime + cookieFlags }
    },
    clearCookie: cookieName + '=; Max-Age=0' + cookieFlags,
  }
}

export const loginPage = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>登录 · 送货单发票识别助手</title><link rel="icon" href="data:,">
<style>
*{box-sizing:border-box}body{margin:0;min-height:100dvh;display:grid;place-items:center;background:#f3f6f6;color:#172c33;font:16px/1.55 "Microsoft YaHei",system-ui,sans-serif}
main{width:min(26rem,92vw);padding:2.25rem;background:white;border:1px solid #cddadb;border-radius:12px}
h1{font-size:1.45rem;margin:0 0 1.6rem}label{display:block;font-weight:600}input,button{font:inherit;width:100%;padding:.65rem .8rem;border-radius:6px}
input{margin-top:.4rem;border:1px solid #829698}input:focus-visible,button:focus-visible{outline:3px solid #11998b;outline-offset:2px}
p{font-size:.9rem;color:#53676b}button{border:0;background:#166861;color:white;font-weight:600;cursor:pointer}#message{color:#a62c24;margin-bottom:0}#message:empty{display:none}
</style><main><h1>登录送货单发票识别助手</h1>
<form><label for="password">同步服务访问口令</label><input id="password" type="password" autocomplete="current-password" required>
<p>登录后，此浏览器会记住你 30 天。</p><button>登录</button><p role="alert" id="message"></p></form></main>
<script>document.querySelector('form').onsubmit=async event=>{
event.preventDefault();const button=document.querySelector('button'),message=document.getElementById('message');
button.disabled=true;message.textContent='';
try{const r=await fetch('/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:document.getElementById('password').value})});
if(r.ok){location.replace('/');return}message.textContent=(await r.json()).error}
catch{message.textContent='无法连接同步服务，请稍后重试。'}finally{button.disabled=false}
};</script></html>`
