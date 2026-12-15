import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import nodemailer from 'nodemailer';
import { AUDIT_EMAIL_IMAGE_CID } from './auditEmail.ts';

// Email goes out through the business mailbox's SMTP server (Hostinger by default).
export interface MailEnv {
  MAIL_AUDIT_REPORTS_ENABLED?: string;
  MAIL_FORM_NOTIFICATIONS_ENABLED?: string;
  MAIL_SENDER_EMAIL?: string;
  MAIL_NOTIFICATION_EMAIL?: string;
  SMTP_HOST?: string;
  SMTP_PORT?: string;
  SMTP_USER?: string;
  SMTP_PASSWORD?: string;
}

type Delivery = { sent: true } | { sent: false; code: string };

/** The part of a nodemailer transport this module uses; tests supply a fake one. */
export interface MailTransport {
  sendMail(message: Record<string, unknown>): Promise<{ accepted?: unknown[]; rejected?: unknown[] }>;
  verify(): Promise<unknown>;
  close(): void;
}

const sent = new Map<string, number>();
const active = new Map<string, Promise<Delivery>>();
const CACHE_MS = 10 * 60_000;
const TIMEOUT_MS = 20_000;
// One plain mailbox per header: disallow control characters and address lists.
const mailbox = /^[a-zA-Z0-9.!#$%&'*+\-/=?^_`{|}~]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,}$/;
const hostname = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;

const defaultTransport = (settings: SmtpSettings): MailTransport => nodemailer.createTransport({
  host: settings.host, port: settings.port,
  // Port 465 is SSL from the first byte; 587 upgrades with STARTTLS and must not fall back to plain text.
  secure: settings.port === 465, requireTLS: settings.port !== 465,
  auth: { user: settings.user, pass: settings.password },
  connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: TIMEOUT_MS,
}) as unknown as MailTransport;
let transportFactory = defaultTransport;

/** Tests only: replace the SMTP connection. Call with no argument to restore it. */
export function setMailTransportForTests(factory?: (settings: SmtpSettings) => MailTransport) {
  sent.clear();
  transportFactory = factory ?? defaultTransport;
}

export interface SmtpSettings { host: string; port: number; user: string; password: string; from: string }

export function smtpSettings(env: MailEnv): SmtpSettings | undefined {
  const from = env.MAIL_SENDER_EMAIL?.trim() || '';
  const host = env.SMTP_HOST?.trim() || 'smtp.hostinger.com';
  const port = Number(env.SMTP_PORT?.trim() || 465);
  const user = env.SMTP_USER?.trim() || from;
  const password = env.SMTP_PASSWORD ?? '';
  if (!password || !user || user.length > 254 || from.length > 254 || !mailbox.test(from) || !hostname.test(host)
    || (port !== 465 && port !== 587)) return undefined;
  return { host, port, user, password, from };
}

export function mailAuditEnabled(env: MailEnv) {
  return env.MAIL_AUDIT_REPORTS_ENABLED === 'true';
}

interface MailMessage {
  to: string;
  submissionId: string;
  text: string;
  html?: string;
  subject: string;
  replyTo?: string;
}

export async function sendAuditReportEmail(input: Omit<MailMessage, 'subject'> & { subject?: string }, env: MailEnv): Promise<Delivery> {
  if (!mailAuditEnabled(env)) return { sent: false, code: 'MAIL_DISABLED' };
  return sendMailMessage({ ...input, subject: input.subject ?? 'Your cleaning business audit - Invent Tomorrow' }, env);
}

export function mailFormsEnabled(env: MailEnv) {
  return (env.MAIL_FORM_NOTIFICATIONS_ENABLED ?? env.MAIL_AUDIT_REPORTS_ENABLED) === 'true';
}

// The recipient is server-configured, never selected by the public form.
export async function sendFormNotification(input: Omit<MailMessage, 'to' | 'html'>, env: MailEnv): Promise<Delivery> {
  if (!mailFormsEnabled(env)) return { sent: false, code: 'MAIL_DISABLED' };
  return sendMailMessage({ ...input, to: env.MAIL_NOTIFICATION_EMAIL?.trim() || env.MAIL_SENDER_EMAIL?.trim() || '' }, env);
}

/** Daily check: logs in to the mail server without sending anything. Returns the problem, or nothing when healthy. */
export async function mailProblem(env: MailEnv): Promise<string | undefined> {
  const settings = smtpSettings(env);
  if (!settings) return 'a mail setting is missing or invalid';
  const transport = transportFactory(settings);
  try {
    await Promise.race([transport.verify(), new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS).unref())]);
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    return code === 'EAUTH' ? 'the mail server rejected the mailbox login; check the password'
      : 'the check could not reach the mail server';
  } finally { transport.close(); }
}

// Server-only; there is no public arbitrary-message endpoint. Coalescing is per process.
async function sendMailMessage(input: MailMessage, env: MailEnv): Promise<Delivery> {
  const settings = smtpSettings(env);
  if (!settings) return { sent: false, code: 'MAIL_NOT_CONFIGURED' };
  if (input.to.length > 254 || !mailbox.test(input.to) || !input.text.trim() || input.text.length > 30_000
    || !/^[\x20-\x7e]{1,150}$/.test(input.subject) || (input.replyTo !== undefined && (input.replyTo.length > 254 || !mailbox.test(input.replyTo)))
    || (input.html !== undefined && (!input.html.trim() || Buffer.byteLength(input.html, 'utf8') > 100_000))) {
    return { sent: false, code: 'MAIL_INVALID_MESSAGE' };
  }
  const key = createHash('sha256').update(JSON.stringify([
    settings.host, settings.port, settings.user, settings.password, settings.from, input.to.toLowerCase(), input.submissionId, input.text, input.html, input.subject, input.replyTo,
  ])).digest('hex');
  for (const [id, expires] of sent) if (expires <= Date.now()) sent.delete(id);
  if (sent.has(key)) return { sent: true };
  const pending = active.get(key);
  if (pending) return pending;
  if (active.size >= 20) return { sent: false, code: 'MAIL_BUSY' };

  const task = (async (): Promise<Delivery> => {
    let transport: MailTransport | undefined;
    try {
      transport = transportFactory(settings);
      const result = await Promise.race([
        transport.sendMail({
          from: { name: 'Invent Tomorrow', address: settings.from }, to: input.to, subject: input.subject,
          ...(input.replyTo ? { replyTo: input.replyTo } : {}),
          messageId: `<audit-${key}@inventtomorrow.pro>`, text: input.text,
          ...(input.html ? {
            html: input.html,
            // Reuse the unchanged homepage hero; includeFiles packages it on Vercel.
            attachments: [{ filename: 'audit-hero.jpg', cid: AUDIT_EMAIL_IMAGE_CID, contentType: 'image/jpeg', contentDisposition: 'inline',
              content: readFileSync(new URL('../public/images/hero-cleaning-automation.jpg', import.meta.url)) }],
          } : {}),
        }),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS).unref()),
      ]);
      // Only the server naming the recipient as accepted counts as delivered.
      const accepted = (result?.accepted ?? []).map((address) => String(address).toLowerCase());
      if (!accepted.includes(input.to.toLowerCase()) || (result.rejected?.length ?? 0) > 0) return { sent: false, code: 'MAIL_SEND_FAILED' };
      if (sent.size >= 256) sent.delete(sent.keys().next().value!);
      sent.set(key, Date.now() + CACHE_MS);
      return { sent: true };
    } catch (error) {
      // Server replies, passwords and lead details must never enter logs or API errors.
      return { sent: false, code: (error as { code?: unknown })?.code === 'EAUTH' ? 'MAIL_AUTH_FAILED' : 'MAIL_UNAVAILABLE' };
    } finally { transport?.close(); }
  })();
  active.set(key, task);
  try { return await task; } finally { active.delete(key); }
}
