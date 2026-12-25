import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import type { Ctx } from '../context';

/**
 * Fraud prevention headers. The law requires software to tell HMRC about the device and network behind every VAT call. What can't be
 * found out is left out, never made up, and whoever runs the server has to explain to HMRC why it is missing. Specification 3.3,
 * read on 25 December 2026: https://developer.service.hmrc.gov.uk/guides/fraud-prevention/
 */
export const PRODUCT = 'NewBooks', VERSION = '1.0.0';
export interface Device { id: string; agent: string; screens: { w: number; h: number; scale: number; depth: number }[]; window: { w: number; h: number }; /** Minutes ahead of UTC. */ zone: number }
export interface Visitor { device: Device; ip: string | null; port: string | null; at: Date; email: string; /** When they last gave a code from their phone, and which one it belongs to. */ second?: { at: string; ref: string } | null }

const e = encodeURIComponent, pairs = (o: Record<string, string | number>) => Object.entries(o).map(([k, v]) => `${e(k)}=${e(String(v))}`).join('&');
const zone = (m: number) => `UTC${m < 0 ? '-' : '+'}${String(Math.floor(Math.abs(m) / 60)).padStart(2, '0')}:${String(Math.abs(m) % 60).padStart(2, '0')}`;
const plain = (s: string) => s.replace(/[^\x20-\x7e]/g, '');
/** An address that means something outside the network it is used on. */
export function isPublic(ip: string | null | undefined): ip is string {
  const v = (ip ?? '').replace(/^::ffff:/i, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v)) { const [a, b] = v.split('.').map(Number); return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) || (a === 192 && b === 168)) && v.split('.').every((x) => Number(x) < 256); }
  return /^[0-9a-f:]+$/i.test(v) && v.includes(':') && /^[23]/.test(v);
}
export function webHeaders(ctx: Ctx, v: Visitor): Record<string, string> {
  const d = v.device, ip = isPublic(v.ip) ? v.ip.replace(/^::ffff:/i, '') : null, server = isPublic(process.env.NEWBOOKS_PUBLIC_IP) ? process.env.NEWBOOKS_PUBLIC_IP : null, port = Number(v.port);
  return {
    'Gov-Client-Connection-Method': 'WEB_APP_VIA_SERVER', 'Gov-Client-Browser-JS-User-Agent': plain(d.agent), 'Gov-Client-Device-ID': d.id,
    ...(v.second ? { 'Gov-Client-Multi-Factor': pairs({ type: 'TOTP', timestamp: v.second.at, 'unique-reference': v.second.ref }) } : {}),
    ...(ip ? { 'Gov-Client-Public-IP': ip, 'Gov-Client-Public-IP-Timestamp': v.at.toISOString() } : {}),
    ...(ip && Number.isInteger(port) && port > 0 && port < 65_536 && port !== 80 && port !== 443 ? { 'Gov-Client-Public-Port': String(port) } : {}),
    'Gov-Client-Screens': d.screens.map((s) => pairs({ width: s.w, height: s.h, 'scaling-factor': s.scale, 'colour-depth': s.depth })).join(','),
    'Gov-Client-Timezone': zone(d.zone), 'Gov-Client-User-IDs': pairs({ newbooks: v.email, 'newbooks-id': ctx.userId ?? '' }), 'Gov-Client-Window-Size': pairs({ width: d.window.w, height: d.window.h }),
    ...(ip && server ? { 'Gov-Vendor-Forwarded': pairs({ by: server, for: ip }) } : {}), ...(server ? { 'Gov-Vendor-Public-IP': server } : {}),
    'Gov-Vendor-Product-Name': e(PRODUCT), 'Gov-Vendor-Version': pairs({ newbooks: VERSION }),
  };
}
const read = async (f: string) => { try { return (await readFile(/* turbopackIgnore: true */ f, 'utf8')).trim(); } catch { return ''; } };
/** The same for what NewBooks asks by itself during the daily round, when nobody is there and the device is this server. */
export async function serverHeaders(ctx: Ctx): Promise<Record<string, string>> {
  const nets = Object.values(os.networkInterfaces()).flat().filter((n) => n && !n.internal).map((n) => n!), at = new Date(), user = (() => { try { return os.userInfo().username; } catch { return 'server'; } })();
  await ctx.db.q('insert into this_server (host, device) values ($1,$2) on conflict do nothing', [os.hostname(), randomUUID()]);
  const [{ device }] = await ctx.db.q<{ device: string }>('select device from this_server where host = $1', [os.hostname()]), macs = [...new Set(nets.map((n) => n.mac).filter((m) => m !== '00:00:00:00:00:00'))];
  return {
    'Gov-Client-Connection-Method': 'BATCH_PROCESS_DIRECT', 'Gov-Client-Device-ID': device,
    'Gov-Client-Local-IPs': nets.map((n) => e(n.address.split('%')[0])).join(','), 'Gov-Client-Local-IPs-Timestamp': at.toISOString(), ...(macs.length ? { 'Gov-Client-MAC-Addresses': macs.map(e).join(',') } : {}),
    'Gov-Client-Timezone': zone(-at.getTimezoneOffset()), 'Gov-Client-User-Agent': pairs({ 'os-family': os.type(), 'os-version': os.release(), 'device-manufacturer': plain(await read('/sys/class/dmi/id/sys_vendor')), 'device-model': plain(await read('/sys/class/dmi/id/product_name')) }),
    'Gov-Client-User-IDs': pairs({ os: user, newbooks: ctx.org.id }), 'Gov-Vendor-Product-Name': e(PRODUCT), 'Gov-Vendor-Version': pairs({ newbooks: VERSION }),
  };
}
/** Marks one phone without saying anything about it. */
export const refOf = (secret: string): string => createHash('sha256').update(`newbooks second step ${secret}`).digest('hex');

/** Reads what the page noticed about the device. Anything odd is refused, because HMRC must not be told something that isn't so. */
export function deviceFrom(text: string, id: string, agent: string): Device | null {
  let d: any; try { d = JSON.parse(text); } catch { return null; }
  const whole = (n: unknown, most = 100_000): n is number => Number.isInteger(n) && (n as number) > 0 && (n as number) <= most;
  if (!d || !Array.isArray(d.screens) || !d.screens.length || !d.screens.every((s: any) => whole(s?.w) && whole(s?.h) && typeof s.scale === 'number' && s.scale > 0 && s.scale < 100 && whole(s.depth, 64)) || !whole(d.window?.w) || !whole(d.window?.h) || !Number.isInteger(d.zone) || Math.abs(d.zone) > 14 * 60) return null;
  return { id, agent: typeof d.agent === 'string' && d.agent ? d.agent.slice(0, 1000) : agent, screens: d.screens.slice(0, 8).map((s: any) => ({ w: s.w, h: s.h, scale: Math.round(s.scale * 100) / 100, depth: s.depth })), window: { w: d.window.w, h: d.window.h }, zone: d.zone };
}
