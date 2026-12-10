// Relay for the US-stock board (meigu-board-sync Worker) for networks where
// *.workers.dev is inaccessible (mainland China). Same pattern as sync.mjs
// in this repo (push-site relay), but a separate function with namespaced
// paths (/api/meigu/*) so it does not interfere with the push site's
// endpoints (/api/current, /api/latest, ...).
// Page fetches this relay; the relay forwards to the Cloudflare Worker.
// The board data is public (Jason authorized public real data), so CORS is *.
// Only GET is forwarded; the updater POSTs /api/publish straight to the
// Worker from the VM (which can reach workers.dev), never through here.
const WORKER = 'https://meigu-board-sync.jasonz0829vip.workers.dev';
const allowed = {
  current: 'GET',
  quotes: 'GET',
  ashare: 'GET',
  night: 'GET',
};
// Overnight / pre / post prices: Yahoo has no overnight data (verified
// 2026-12-07), Sina gb_ does, but Sina requires a finance.sina.com.cn
// Referer, so the browser on github.io gets Forbidden. Fetch server-side
// here and hand the page parsed JSON. Fields: f[1] regular price,
// f[2] regular pct, f[4] regular change, f[21] extended price,
// f[22] extended pct vs regular close, f[23] extended change,
// f[24] extended quote time (ET), f[25] regular close time (ET),
// f[37] extended quote epoch seconds.
const NIGHT_TICKERS = ['AAPL','MSFT','NVDA','AMZN','GOOGL','META','TSLA','SPCX','SKHY','QQQ','SOXX','AVGO','MU','SNDK','INTC','AMD','MRVL','AMAT','ASML','LRCX','KLAC','WDC','LITE','GLW'];
async function nightQuotes() {
  const list = NIGHT_TICKERS.map(t => 'gb_' + t.toLowerCase()).join(',');
  const r = await fetch('https://hq.sinajs.cn/list=' + list, {
    headers: { Referer: 'https://finance.sina.com.cn' },
    signal: AbortSignal.timeout(15000),
    cache: 'no-store',
  });
  if (!r.ok) throw new Error('sina http ' + r.status);
  const text = new TextDecoder('iso-8859-1').decode(await r.arrayBuffer());
  const quotes = {};
  for (const line of text.split('\n')) {
    const m = /hq_str_gb_(\w+)="([^"]*)"/.exec(line);
    if (!m) continue;
    const f = m[2].split(',');
    if (f.length < 38) continue;
    const num = i => { const v = parseFloat(f[i]); return Number.isFinite(v) ? v : null; };
    quotes[m[1].toUpperCase()] = {
      regPrice: num(1), regPct: num(2), regChg: num(4),
      extPrice: num(21), extPct: num(22), extChg: num(23),
      extTimeET: f[24] || null, regTimeET: f[25] || null, extEpoch: num(37),
    };
  }
  if (!Object.keys(quotes).length) throw new Error('sina empty');
  return { ok: true, fetchedAt: new Date().toISOString(), source: 'sina gb_ via relay', quotes };
}
const MAX_RESPONSE = 2 * 1024 * 1024; // Worker publish cap is 2MB; snapshot is well under
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '600',
  'Cache-Control': 'no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff',
};
const response = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });

export default async function handler(request) {
  const u = new URL(request.url);
  const name = u.pathname.split('/').filter(Boolean).at(-1);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (!(name in allowed)) return response({ ok: false, error: '不存在该共享接口' }, 404);
  if (request.method !== allowed[name]) return response({ ok: false, error: '不支持的方法' }, 405);
  // night 自 2026-12-10 起改走 Worker /api/night：Netlify 出口抓新浪被拒（实测 ok:false），CF 出口正常
  if (name === 'night') {
    try {
      const cloud = await fetch(WORKER + '/api/night', { method: 'GET', signal: AbortSignal.timeout(30000), cache: 'no-store' });
      const payload = await cloud.text();
      return new Response(payload, { status: cloud.status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });
    } catch (e) { return response({ ok: false, error: '夜盘源暂时不可用，请稍后重试' }, 503); }
  }
  try {
    const cloud = await fetch(WORKER + '/api/' + name, {
      method: 'GET',
      signal: AbortSignal.timeout(30000),
      cache: 'no-store',
    });
    if (cloud.headers.get('Content-Type')?.includes('application/json')) {
      const payload = await cloud.text();
      if (payload.length > MAX_RESPONSE) return response({ ok: false, error: '共享返回数据超过上限' }, 502);
      return new Response(payload, {
        status: cloud.status,
        headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    return response({ ok: false, error: '共享源服务返回无效响应' }, 502);
  } catch (e) {
    return response({ ok: false, error: '共享源暂时不可用，请稍后重试' }, 503);
  }
}

export const config = {
  path: ['/api/meigu/current', '/api/meigu/quotes', '/api/meigu/ashare', '/api/meigu/night'],
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip', 'domain'], windowSize: 60, windowLimit: 30 },
};
