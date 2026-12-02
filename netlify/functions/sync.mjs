// Public, no-login HTTPS relay for Chinese networks where *.workers.dev is inaccessible.
// 推品站照抄驾驶舱 netlify/functions/sync.mjs 的做法：页面只跟这个中转说话，
// 中转再转发给 Cloudflare Worker。页面绝不直连 workers.dev（国内打不开）。
// Deploy as a NEW Netlify Free site; do not attach this to an existing site.
//
// 与驾驶舱不同的一点：驾驶舱只转发脱敏 JSON、原始 Excel 绝不经过中转；
// 推品站的主入口就是上传原始 xlsx，所以 /api/upload 例外——它转发
// multipart/form-data（整本工作簿），body 上限 5MB。其余接口仍只收 JSON。
// TODO（部署时必填）：把 WORKER 换成真实的 Worker 域名。
// 这里故意用 .example.invalid 占位——它永远解析不到，不会误指到别人的服务。
const WORKER = 'https://tuipin-push-sync.jasonz0829vip.workers.dev';
const SITE = 'https://jasonz0829vip.github.io';
const allowed = {
  current: 'GET',
  latest: 'GET',
  versions: 'GET',
  upload: 'POST',
  publish: 'POST',
  restore: 'POST',
};
const MAX_JSON_BODY = 2 * 1024 * 1024; // publish 的 JSON 快照（现约 600KB）
const MAX_UPLOAD_BODY = 5 * 1024 * 1024; // upload 的 xlsx 整本（现 188KB）
const MAX_RESPONSE = 5 * 1024 * 1024; // current 返回的 bundle 约 600KB，留足余量
const cors = {
  'Access-Control-Allow-Origin': SITE,
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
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
  if (request.method === 'POST' && request.headers.get('Origin') !== SITE) {
    return response({ ok: false, error: '仅支持从推品计划网页上传 / 发布' }, 403);
  }
  let body;
  let forwardHeaders = {};
  if (request.method === 'POST') {
    const size = Number(request.headers.get('Content-Length') || 0);
    const contentType = request.headers.get('Content-Type') || '';
    if (name === 'upload') {
      if (!/multipart\/form-data/i.test(contentType)) {
        return response({ ok: false, error: '仅接收 .xlsx 文件上传' }, 415);
      }
      if (size > MAX_UPLOAD_BODY) return response({ ok: false, error: '文件超过 5MB 上限' }, 413);
      body = await request.arrayBuffer();
      if (body.byteLength > MAX_UPLOAD_BODY) return response({ ok: false, error: '文件超过 5MB 上限' }, 413);
      forwardHeaders = { 'Content-Type': contentType };
    } else {
      if (size > MAX_JSON_BODY) return response({ ok: false, error: '汇总数据超过大小限制' }, 413);
      body = await request.arrayBuffer();
      if (body.byteLength > MAX_JSON_BODY) return response({ ok: false, error: '汇总数据超过大小限制' }, 413);
      if (!/application\/json/i.test(contentType)) return response({ ok: false, error: '仅接收 JSON' }, 415);
      forwardHeaders = { 'Content-Type': 'application/json' };
    }
  }
  try {
    const cloud = await fetch(WORKER + '/api/' + name, {
      method: request.method,
      headers: forwardHeaders,
      body,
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
  path: ['/api/current', '/api/latest', '/api/versions', '/api/upload', '/api/publish', '/api/restore'],
  rateLimit: { action: 'rate_limit', aggregateBy: ['ip', 'domain'], windowSize: 60, windowLimit: 30 },
};
