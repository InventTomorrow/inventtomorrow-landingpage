import { createHash, timingSafeEqual } from 'node:crypto';
import { mailAuditEnabled, mailFormsEnabled, mailProblem, type MailEnv } from './mail.ts';
import { postSlack, sheetsRequest, type LeadIntegrationEnv } from './leadIntegrations.ts';

export type HealthEnv = MailEnv & LeadIntegrationEnv & { CRON_SECRET?: string };

// Vercel Cron sends "Authorization: Bearer <CRON_SECRET>". Hashing gives equal lengths to compare.
function authorized(header: string, secret: string) {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(header), digest(`Bearer ${secret}`));
}

/** Returns what is wrong with the saved Google Sheets login, or nothing when it is healthy. */
async function loginProblem(env: HealthEnv, refreshToken: string | undefined, signal: AbortSignal,
  use?: (accessToken: string) => Promise<unknown>): Promise<string | undefined> {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret || !refreshToken?.trim()) return 'a Google setting is missing';
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, signal,
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken.trim(), grant_type: 'refresh_token' }),
    });
    if (response.status >= 500) return 'Google did not answer; this may clear by itself';
    if (!response.ok) return 'Google rejected the saved login; reconnect it';
    const token = await response.json() as { access_token?: string; refresh_token_expires_in?: number };
    if (!token.access_token) return 'Google rejected the saved login; reconnect it';
    await use?.(token.access_token);
    // Google only sends this for a login with an end date, such as one made while the app is in "Testing".
    if (token.refresh_token_expires_in) {
      const days = Math.max(0, Math.floor(token.refresh_token_expires_in / 86_400));
      return `the login expires in ${days} day(s); publish the Google app, then reconnect`;
    }
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' && /^SHEETS_/.test(code) ? `cannot open the spreadsheet (${code})` : 'the check could not reach Google';
  }
}

/** Daily check that the mailbox login and the lead spreadsheet still work. Sends no email and writes no rows. */
export async function checkGoogleHealth(authorization: string, env: HealthEnv) {
  const secret = env.CRON_SECRET?.trim();
  if (!secret || secret.length < 16) return { status: 503, body: { error: 'CRON_SECRET is not set.' } };
  if (!authorized(authorization, secret)) return { status: 401, body: { error: 'Unauthorized.' } };

  const signal = AbortSignal.timeout(20_000);
  const problems: string[] = [];
  if (mailAuditEnabled(env) || mailFormsEnabled(env)) {
    const problem = await mailProblem(env);
    if (problem) problems.push(`Email: ${problem}`);
  }
  if (env.GOOGLE_SHEETS_ENABLED === 'true') {
    const problem = await loginProblem(env, env.GOOGLE_SHEETS_REFRESH_TOKEN, signal,
      (token) => sheetsRequest(env, token, '?fields=spreadsheetId', signal));
    if (problem) problems.push(`Lead spreadsheet: ${problem}`);
  }

  let alerted = false;
  if (problems.length && env.SLACK_LEAD_ALERTS_ENABLED === 'true') {
    try {
      await postSlack(env, ['WARNING: the website has an email or Google problem.', ...problems,
        'How to fix: docs/lead-integrations-setup.md, "Daily health check".'], AbortSignal.timeout(8_000), 'Website email or Google problem.');
      alerted = true;
    } catch { console.error('[google-health] Slack warning failed'); }
  }
  if (problems.length) console.error('[google-health]', problems.join('; '));
  return { status: problems.length ? 503 : 200, body: { ok: !problems.length, problems, alerted } };
}
