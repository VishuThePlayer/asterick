/**
 * Live run events for browsers that reach the app through this web server (the phone, via the
 * tunnel). The general `/v1/*` rewrite in next.config.ts can hold a slow stream back, so this
 * route pipes the API's stream straight through, byte for byte.
 *
 * Security: the API decides "laptop or outside?" from the request's headers. This server calls
 * the API over loopback, so it MUST pass on who the real caller is. If it cannot tell, it says
 * "unknown", which the API treats as an outside caller that needs a pairing session.
 */
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const API = process.env.APPLYER_API ?? 'http://127.0.0.1:8787';
/** Headers that identify the caller or carry its session. Nothing else is forwarded. */
const PASS_THROUGH = ['cookie', 'cf-connecting-ip', 'cf-ray', 'cdn-loop', 'x-forwarded-for', 'x-forwarded-proto', 'last-event-id'];

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[A-Za-z0-9-]{1,64}$/.test(id)) return Response.json({ code: 'BAD_REQUEST', message: 'Invalid run id.' }, { status: 400 });

  const headers = new Headers({ accept: 'text/event-stream' });
  for (const name of PASS_THROUGH) { const value = request.headers.get(name); if (value) headers.set(name, value); }
  // The host the browser actually used; a tunnel address here marks the caller as remote.
  // Only the real Host header counts: an "x-forwarded-host" sent by the caller could be a lie.
  headers.set('x-forwarded-host', request.headers.get('host') ?? 'unknown');

  const from = Number(new URL(request.url).searchParams.get('from') ?? 0) || 0;
  let upstream: Response;
  try { upstream = await fetch(`${API}/v1/runs/${id}/events?from=${from}`, { headers, signal: request.signal, cache: 'no-store' }); }
  catch { return Response.json({ code: 'API_UNREACHABLE', message: 'The Applyer API is not reachable.' }, { status: 502 }); }

  // 401 / 403 / 404 are passed on unchanged so the page can show the pairing screen or stop following.
  if (!upstream.ok || !upstream.body) return new Response(upstream.body, { status: upstream.status, headers: { 'content-type': upstream.headers.get('content-type') ?? 'application/json' } });

  return new Response(upstream.body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no', Connection: 'keep-alive' },
  });
}
