import assert from 'node:assert/strict';
import test from 'node:test';
import { mailProblem, sendAuditReportEmail, sendFormNotification, setMailTransportForTests, smtpSettings } from '../server/mail.ts';
import { fakeMail, mailSettings } from './fake-mail.ts';

const env = { ...mailSettings };
const input = (id) => ({ to: 'lead@example.com', submissionId: id, text: 'FULL REPORT\nThird finding: résumé — café\nThe next conversation.' });

test('Hostinger SMTP is the default and only safe ports and hosts are accepted', () => {
  assert.deepEqual(smtpSettings(env), { host: 'smtp.hostinger.com', port: 465, user: 'reports@example.com', password: 'test-mail-password', from: 'reports@example.com' });
  assert.equal(smtpSettings({ ...env, SMTP_PORT: '587', SMTP_USER: 'login@example.com' }).user, 'login@example.com');
  for (const bad of [{ SMTP_PORT: '25' }, { SMTP_PORT: 'abc' }, { SMTP_HOST: 'host name' }, { SMTP_HOST: 'a.com\r\nBcc: x' },
    { SMTP_PASSWORD: '' }, { MAIL_SENDER_EMAIL: 'x@example.com\r\nBcc: victim@example.com' }, { MAIL_SENDER_EMAIL: '' }]) {
    assert.equal(smtpSettings({ ...env, ...bad }), undefined, JSON.stringify(bad));
  }
});

test('disabled, missing credentials and unsafe headers never contact the mail server', async (t) => {
  const mail = fakeMail(t);
  assert.deepEqual(await sendAuditReportEmail(input('disabled'), {}), { sent: false, code: 'MAIL_DISABLED' });
  assert.deepEqual(await sendAuditReportEmail(input('unconfigured'), { ...env, SMTP_PASSWORD: '' }), { sent: false, code: 'MAIL_NOT_CONFIGURED' });
  for (const to of ['lead@example.com\r\nBcc: victim@example.com', 'one@example.com,two@example.com', 'Lead <lead@example.com>', 'invalid']) {
    assert.equal((await sendAuditReportEmail({ ...input('invalid'), to }, env)).sent, false);
  }
  assert.equal((await sendAuditReportEmail(input('unsafe-from'), { ...env, MAIL_SENDER_EMAIL: 'x@example.com\r\nBcc: victim@example.com' })).sent, false);
  assert.equal(mail.connections.length, 0);
});

test('the report is sent through SMTP with the full text, a sender name and a stable Message-ID, coalescing retries', async (t) => {
  const mail = fakeMail(t);
  const message = input('concurrent-and-retry');
  assert.deepEqual(await Promise.all([sendAuditReportEmail(message, env), sendAuditReportEmail(message, env)]), [{ sent: true }, { sent: true }]);
  assert.deepEqual(await sendAuditReportEmail(message, env), { sent: true });
  assert.equal(mail.sent.length, 1);
  const [sent] = mail.sent;
  assert.deepEqual(mail.connections[0], { host: 'smtp.hostinger.com', port: 465, user: 'reports@example.com', password: 'test-mail-password', from: 'reports@example.com' });
  assert.deepEqual(sent.from, { name: 'Invent Tomorrow', address: 'reports@example.com' });
  assert.equal(sent.to, 'lead@example.com');
  assert.equal(sent.subject, 'Your cleaning business audit - Invent Tomorrow');
  assert.equal(sent.text, message.text);
  assert.match(sent.messageId, /^<audit-[0-9a-f]{64}@inventtomorrow\.pro>$/);
  assert.equal(sent.html, undefined);
  assert.equal((await sendAuditReportEmail({ ...message, to: 'other@example.com' }, env)).sent, true);
  assert.equal(mail.sent.length, 2, 'recipient participates in the deduplication key');
});

test('mail failures, rejected recipients and timeouts never report sent or expose secrets', async (t) => {
  const cases = [
    { sendError: { code: 'EAUTH' }, code: 'MAIL_AUTH_FAILED' },
    { sendError: { code: 'ECONNECTION' }, code: 'MAIL_UNAVAILABLE' },
    { sendError: { code: 'ETIMEDOUT' }, code: 'MAIL_UNAVAILABLE' },
    { reply: () => ({ accepted: [], rejected: ['lead@example.com'] }), code: 'MAIL_SEND_FAILED' },
    { reply: (message) => ({ accepted: [message.to, 'extra@example.com'], rejected: ['bcc@example.com'] }), code: 'MAIL_SEND_FAILED' },
    { reply: () => undefined, code: 'MAIL_SEND_FAILED' },
    { reply: () => ({ accepted: ['someone-else@example.com'], rejected: [] }), code: 'MAIL_SEND_FAILED' },
  ];
  for (const [index, scenario] of cases.entries()) {
    fakeMail(t, scenario);
    const result = await sendAuditReportEmail(input(`failure-${index}`), env);
    assert.deepEqual(result, { sent: false, code: scenario.code });
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|test-mail-password/);
  }
  const mail = fakeMail(t);
  assert.equal((await sendAuditReportEmail(input('failure-0'), env)).sent, true, 'failed attempts can be retried');
  assert.equal(mail.sent.length, 1);
});

test('form notifications go to the team inbox, have an independent off switch and reject unsafe headers', async (t) => {
  const mail = fakeMail(t);
  const notification = { subject: 'New audit request', text: 'Contact details', submissionId: 'safe-form-test', replyTo: 'lead@example.com' };
  assert.equal((await sendFormNotification(notification, { ...env, MAIL_FORM_NOTIFICATIONS_ENABLED: 'false' })).sent, false);
  assert.equal((await sendFormNotification({ ...notification, replyTo: 'lead@example.com\r\nBcc: victim@example.com' }, env)).sent, false);
  assert.equal((await sendFormNotification({ ...notification, subject: 'Subject\r\nBcc: victim@example.com' }, env)).sent, false);
  assert.equal(mail.connections.length, 0);
  assert.equal((await sendFormNotification(notification, env)).sent, true);
  assert.equal(mail.sent[0].to, 'reports@example.com', 'defaults to the sending mailbox');
  assert.equal(mail.sent[0].replyTo, 'lead@example.com');
  assert.equal((await sendFormNotification({ ...notification, submissionId: 'second' }, { ...env, MAIL_NOTIFICATION_EMAIL: 'team@example.com' })).sent, true);
  assert.equal(mail.sent[1].to, 'team@example.com');
});

test('the mailbox check logs in without sending, and names a rejected password', async (t) => {
  const mail = fakeMail(t);
  assert.equal(await mailProblem(env), undefined);
  assert.equal(mail.sent.length, 0);
  fakeMail(t, { verifyError: { code: 'EAUTH' } });
  assert.match(await mailProblem(env), /rejected the mailbox login/);
  fakeMail(t, { verifyError: { code: 'ECONNECTION' } });
  assert.match(await mailProblem(env), /could not reach the mail server/);
  assert.match(await mailProblem({ ...env, SMTP_PASSWORD: '' }), /missing or invalid/);
  setMailTransportForTests();
});
