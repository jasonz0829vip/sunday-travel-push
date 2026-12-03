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
};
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
  path: ['/api/meigu/current', '/api/meigu/quotes', '/api/meigu/ashare'],
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip', 'domain'], windowSize: 60, windowLimit: 30 },
};
