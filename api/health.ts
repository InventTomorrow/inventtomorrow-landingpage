import { checkGoogleHealth } from '../server/googleHealth.ts';

interface Req {
  headers: Record<string, string | string[] | undefined>;
}
interface Res {
  status(code: number): Res;
  setHeader(name: string, value: string): void;
  json(body: unknown): void;
}

// Run once a day by the cron entry in vercel.json.
export default async function handler(req: Req, res: Res) {
  res.setHeader('Cache-Control', 'no-store');
  const header = req.headers.authorization;
  const result = await checkGoogleHealth((Array.isArray(header) ? header[0] : header) ?? '', process.env);
  res.status(result.status).json(result.body);
}
