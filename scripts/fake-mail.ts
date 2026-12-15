import { setMailTransportForTests, type SmtpSettings } from '../server/mail.ts';

export const mailSettings = {
  MAIL_AUDIT_REPORTS_ENABLED: 'true', MAIL_SENDER_EMAIL: 'reports@example.com', SMTP_PASSWORD: 'test-mail-password',
};

/**
 * Replaces the SMTP connection for one test. `sendError` / `verifyError` make that step fail with the given
 * error fields (for example { code: 'EAUTH' }); `reply` overrides what the server says about the message.
 */
interface FakeMailState {
  sendError?: Record<string, unknown>;
  verifyError?: Record<string, unknown>;
  reply?: (message: any) => { accepted?: unknown[]; rejected?: unknown[] } | undefined;
}

export function fakeMail(t: { after(fn: () => void): void }, options: FakeMailState = {}) {
  const state: FakeMailState = { ...options }; // change state.sendError / verifyError during a test to switch behaviour
  const sent: any[] = [];
  const connections: SmtpSettings[] = [];
  setMailTransportForTests((settings: SmtpSettings) => {
    connections.push(settings);
    return {
      async sendMail(message: any) {
        if (state.sendError) throw Object.assign(new Error('PRIVATE smtp server reply test-mail-password'), state.sendError);
        sent.push(message);
        return (state.reply ? state.reply(message) : { accepted: [message.to], rejected: [] }) as { accepted?: unknown[]; rejected?: unknown[] };
      },
      async verify() {
        if (state.verifyError) throw Object.assign(new Error('PRIVATE smtp server reply test-mail-password'), state.verifyError);
        return true;
      },
      close() {},
    };
  });
  t.after(() => setMailTransportForTests());
  return { sent, connections, state };
}
