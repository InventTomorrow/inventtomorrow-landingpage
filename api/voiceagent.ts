import { handleVoiceAgent } from '../server/voiceAgent.ts';

// Minimal shapes for Vercel's Node request/response, so no extra type package is needed.
interface Req {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}
interface Res {
  status(code: number): Res;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
}

export default async function handler(req: Req, res: Res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  const forwarded = req.headers['x-forwarded-for'];
  const ip = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
  const result = await handleVoiceAgent({ method: req.method, headers: req.headers, ip }, process.env);
  if (result.allow) res.setHeader('Allow', result.allow);
  res.status(result.status).json(result.body);
}
