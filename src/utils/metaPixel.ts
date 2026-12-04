// Browser half of Meta tracking. Does nothing unless VITE_META_PIXEL_ID is set at build time.
import { browserAttribution } from './attribution';

type Fbq = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void; queue: unknown[]; loaded: boolean; version: string; push: unknown; disablePushState?: boolean;
};
type PixelWindow = Window & { fbq?: Fbq; _fbq?: Fbq };

const PIXEL_ID: string = (import.meta.env?.VITE_META_PIXEL_ID ?? '').trim();
let started = false;

export function initMetaPixel(pixelId = PIXEL_ID) {
  if (started || typeof window === 'undefined' || !/^\d{5,30}$/.test(pixelId)) return;
  started = true;
  const target = window as PixelWindow;
  if (!target.fbq) {
    // Meta's standard queueing stub, written here because the site's CSP forbids inline scripts.
    const fbq = function (...args: unknown[]) {
      if (fbq.callMethod) fbq.callMethod(...args);
      else fbq.queue.push(args);
    } as Fbq;
    fbq.queue = [];
    fbq.loaded = true;
    fbq.version = '2.0';
    fbq.push = fbq;
    target.fbq = target._fbq = fbq;
    const script = document.createElement('script');
    script.async = true;
    script.src = 'https://connect.facebook.net/en_US/fbevents.js';
    document.head.appendChild(script);
  }
  // Page views are sent by the router (once per route); only explicit events are collected.
  target.fbq.disablePushState = true;
  target.fbq('set', 'autoConfig', false, pixelId);
  target.fbq('init', pixelId);
}

function fbq(...args: unknown[]) {
  if (started) (window as PixelWindow).fbq?.(...args);
}

export function trackPageView() {
  fbq('track', 'PageView');
}

// The event ID matches the server's Conversions API event so Meta de-duplicates the pair.
export function trackMetaEvent(name: 'Lead' | 'QualifiedLead' | 'Schedule', eventId: string) {
  fbq(name === 'QualifiedLead' ? 'trackCustom' : 'track', name, {}, { eventID: eventId });
}

export function fbcFrom(cookie: string, fbclid: string | undefined, now = Date.now()) {
  return readCookie(cookie, '_fbc') || (fbclid ? `fb.1.${now}.${fbclid}` : undefined);
}

function readCookie(cookie: string, name: string) {
  return cookie.split('; ').find((entry) => entry.startsWith(`${name}=`))?.slice(name.length + 1) || undefined;
}

// Sent with each form so the server event can be matched to the ad click. Empty when tracking is off.
export function metaFormContext() {
  if (!PIXEL_ID || typeof document === 'undefined') return {};
  return {
    meta: { fbp: readCookie(document.cookie, '_fbp'), fbc: fbcFrom(document.cookie, browserAttribution().fbclid) },
    eventSourceUrl: window.location.href,
  };
}
