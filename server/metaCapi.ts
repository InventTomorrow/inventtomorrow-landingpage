import { createHash } from 'node:crypto';

// Meta Conversions API: the server copy of the browser Pixel events. Both send the same
// event name and event ID, so Meta counts each conversion once.
const GRAPH_API_VERSION = 'v26.0';
const TIMEOUT_MS = 4000;

export interface MetaEnv {
  META_PIXEL_ID?: string;
  VITE_META_PIXEL_ID?: string;
  META_CAPI_ACCESS_TOKEN?: string;
  META_CAPI_TEST_EVENT_CODE?: string;
}

export interface MetaClient {
  userAgent?: string;
  // Keeps the serverless function alive while events send after the response.
  background?: (task: Promise<unknown>) => void;
}

export interface MetaEvent {
  eventName: 'Lead' | 'QualifiedLead' | 'Schedule';
  eventId: string;
  email?: string;
  phone?: string;
  name?: string;
  ip?: string;
  userAgent?: string;
  browserIds?: unknown;
  sourceUrl?: unknown;
  customData?: Record<string, string>;
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

// _fbp / _fbc cookie values look like fb.1.<timestamp>.<id>; anything else is dropped.
function browserId(value: unknown, key: 'fbp' | 'fbc') {
  const id = value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  return typeof id === 'string' && id.length <= 600 && /^fb\.\d\.\d+\.[^\s;]+$/.test(id) ? id : undefined;
}

function webUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2000) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch { return undefined; }
}

export function metaEventPayload(event: MetaEvent, now = Date.now()) {
  const email = event.email?.trim().toLowerCase();
  const phone = event.phone?.replace(/\D/g, '');
  const firstName = event.name?.trim().split(/\s+/)[0]?.toLowerCase();
  const fbp = browserId(event.browserIds, 'fbp');
  const fbc = browserId(event.browserIds, 'fbc');
  const sourceUrl = webUrl(event.sourceUrl);
  return {
    event_name: event.eventName,
    event_time: Math.floor(now / 1000),
    event_id: event.eventId,
    action_source: 'website',
    ...(sourceUrl ? { event_source_url: sourceUrl } : {}),
    user_data: {
      ...(email ? { em: [sha256(email)] } : {}),
      ...(phone ? { ph: [sha256(phone)] } : {}),
      ...(firstName ? { fn: [sha256(firstName)] } : {}),
      ...(event.ip && event.ip !== 'unknown' ? { client_ip_address: event.ip } : {}),
      ...(event.userAgent ? { client_user_agent: event.userAgent.slice(0, 1000) } : {}),
      ...(fbp ? { fbp } : {}),
      ...(fbc ? { fbc } : {}),
    },
    ...(event.customData ? { custom_data: event.customData } : {}),
  };
}

// Never throws and never logs tokens or contact details: ad measurement must not fail a form.
export async function sendMetaEvents(env: MetaEnv, events: MetaEvent[]): Promise<boolean> {
  const pixelId = (env.META_PIXEL_ID || env.VITE_META_PIXEL_ID)?.trim() || '';
  const token = env.META_CAPI_ACCESS_TOKEN?.trim();
  if (!/^\d{5,30}$/.test(pixelId) || !token || !events.length) return false;
  try {
    const testCode = env.META_CAPI_TEST_EVENT_CODE?.trim();
    const response = await fetch(`https://graph.facebook.com/${GRAPH_API_VERSION}/${pixelId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ data: events.map((event) => metaEventPayload(event)), ...(testCode ? { test_event_code: testCode } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) console.warn('[meta-capi] Events not accepted', { status: response.status });
    return response.ok;
  } catch {
    console.warn('[meta-capi] Events not delivered');
    return false;
  }
}

export async function reportMetaEvents(env: MetaEnv, events: MetaEvent[], client?: MetaClient) {
  const task = sendMetaEvents(env, events);
  if (client?.background) client.background(task);
  else await task;
}
