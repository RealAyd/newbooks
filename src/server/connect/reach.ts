import type { Ctx } from '../context';
import { UserError } from '../context';
import { PRACTICE, ServiceKey, service, standIn } from './services';

export interface Ask {
  /** What it is for, in words for the call log. */
  what: string;
  url: string; method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: Record<string, string>; json?: unknown; form?: Record<string, string>; text?: string; type?: string;
  /** Asking twice does no harm, so it is asked again when no answer comes. True for GET. */
  again?: boolean;
  /** False for a service whose "too often" means "not again today", where asking again at once would only use up more of the day's turns. */
  patient?: boolean;
  /** The code this service answers with when there is simply nothing there, which is no problem. */
  none?: string;
  /** What is wrong with an answer that came back as if all was well, for the call log. */
  wrong?: (a: Answer) => string | null;
  seconds?: number;
  connectionId?: string | null; practice: boolean;
}
export interface Answer { status: number; ok: boolean; headers: Headers; text: string; body: any }

/** The other service couldn't be reached, or said no. */
export class Outside extends UserError {
  constructor(message: string, readonly status: number | null, readonly code: string | null = null, /** It may have been received all the same, so ask before sending it again. */ readonly unknown = false) { super(message); }
}
const LEFT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID']);
/** Waits before asking again. Against the stand-ins in tests, a hundredth of the time. */
export const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, standIn() ? ms / 100 : ms));
/** The address without anything that could be a key, for the log. */
const shown = (url: string): string => { const u = new URL(url); for (const k of [...u.searchParams.keys()]) if (/key|token|secret|code|state|sig|password/i.test(k)) u.searchParams.set(k, '…'); return `${u.host === new URL(PRACTICE).host ? 'practice' : u.host}${decodeURI(u.pathname)}${u.search ? decodeURIComponent(u.search) : ''}`.slice(0, 500); };

/**
 * Asks another service something. It is never done inside a change, because an answer can take many seconds and would hold everybody up.
 * What was refused for being too fast, or never left, is tried again. Anything else is only sent twice when that does no harm.
 */
export async function reach(ctx: Ctx, k: ServiceKey, a: Ask): Promise<Answer> {
  if (ctx.changing) throw new Error(`${service(k).name} was called inside a change.`);
  const method = a.method ?? 'GET', again = a.again ?? method === 'GET', name = service(k).name;
  const headers: Record<string, string> = { accept: 'application/json', 'user-agent': 'NewBooks', ...a.headers };
  const body = a.json !== undefined ? JSON.stringify(a.json) : a.form ? new URLSearchParams(a.form).toString() : a.text;
  if (body !== undefined) headers['content-type'] = a.type ?? (a.json !== undefined ? 'application/json' : a.form ? 'application/x-www-form-urlencoded' : 'text/plain; charset=utf-8');
  for (let n = 1; ; n++) {
    const began = Date.now(), last = n >= 3;
    let answer: Answer | null = null, fault: { code: string; words: string } | null = null;
    try {
      const req = new Request(a.url, { method, headers, body });
      const r = a.practice ? await (await import('./practice')).practise(ctx, k, req) : await fetch(req, { redirect: 'manual', signal: AbortSignal.timeout((a.seconds ?? 30) * 1000) });
      const text = await r.text(); let parsed: any = null;
      if (/json/.test(r.headers.get('content-type') ?? '')) try { parsed = JSON.parse(text); } catch { /* read as text instead */ }
      answer = { status: r.status, ok: r.ok, headers: r.headers, text, body: parsed };
    } catch (e) {
      const x = e as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } }, code = x.cause?.code ?? x.code ?? x.name ?? 'fault';
      if (a.practice) throw e;
      fault = { code, words: code === 'TimeoutError' || /TIMEOUT/.test(code) ? 'No answer in time' : `Couldn't connect (${code})` };
    }
    await ctx.db.q('insert into outside_calls (org_id, connection_id, service, what, method, address, status, ms, problem, reference, practice, user_id) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
      [ctx.org.id, a.connectionId ?? null, k, a.what, method, shown(a.url), answer?.status ?? null, Date.now() - began, fault?.words ?? (answer!.ok ? a.wrong?.(answer!) ?? null : (a.none && answer!.body?.code === a.none) || (answer!.status >= 300 && answer!.status < 400) ? null : String(answer!.body?.message ?? answer!.body?.error_description ?? answer!.body?.error ?? 'Refused').slice(0, 300)),
        answer?.headers.get('x-correlationid') ?? answer?.headers.get('x-request-id') ?? null, a.practice, ctx.system ? null : ctx.userId]);
    if (answer && (answer.status !== 429 || a.patient === false) && !(answer.status >= 500 && again)) return answer;
    if (answer && last) return answer;
    // It never left here, so nothing can have been received.
    const left = fault && !LEFT.has(fault.code);
    if (fault && (last || (left && !again))) throw new Outside(left && !again ? `${name} didn't answer, so it isn't known whether this arrived. NewBooks will ask before anything is sent again.` : `${name} couldn't be reached. Try again in a few minutes.`, null, fault.code, !!left && !again);
    const after = Number(answer?.headers.get('retry-after'));
    await pause(Number.isFinite(after) && after > 0 ? Math.min(after, 20) * 1000 : n * 1500);
  }
}
