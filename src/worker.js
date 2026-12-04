import { onRequest, currentTenant } from './api.js';
import { handlePlatformAdmin } from './platform-admin.js';
import { handleReylexId } from './reylex-id.js';

export default {
  async scheduled(event, env, ctx) {
    const {runPmScheduler}=await import('./api.js');
    ctx.waitUntil(runPmScheduler(env.PULSE_DB));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/api/platform-admin' || url.pathname.startsWith('/api/platform-admin/')) {
      return handlePlatformAdmin(request, env, currentTenant);
    }
    if (['/admin', '/admin/'].includes(url.pathname) && ['GET', 'HEAD'].includes(request.method)) {
      const adminUrl = new URL('/admin-shell.txt', url.origin);
      const asset = await env.ASSETS.fetch(new Request(adminUrl, { method: request.method, headers: request.headers }));
      const headers = new Headers(asset.headers);
      headers.set('Content-Type', 'text/html; charset=utf-8');
      headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
      headers.set('Cache-Control', 'no-store');
      headers.set('X-Content-Type-Options', 'nosniff');
      return new Response(asset.body, { status: asset.status, headers });
    }
    if (url.pathname.startsWith('/api/reylex/')) return handleReylexId(request,env);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      return onRequest({ request, env, ctx });
    }
    if (!['GET', 'HEAD'].includes(request.method)) {
      return new Response('Method not allowed', { status: 405 });
    }
    return env.ASSETS.fetch(request);
  }
};
