import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AUDIT_EMAIL_BLUE, AUDIT_EMAIL_IMAGE_CID, renderBusinessAuditEmail } from '../server/auditEmail.ts';
import nodemailer from 'nodemailer';
import { sendAuditReportEmail, setMailTransportForTests } from '../server/mail.ts';
import { fakeMail, mailSettings } from './fake-mail.ts';
import { auditEmailReport } from './fixtures/audit-email-report.mjs';

const image = readFileSync(new URL('../public/images/hero-cleaning-automation.jpg', import.meta.url));

test('the email uses the website blue, every report section and the original numbered-card structure', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  const websiteBlue = css.match(/--color-accent:\s*(#[0-9a-f]{6})/i)[1];
  assert.equal(AUDIT_EMAIL_BLUE.toLowerCase(), websiteBlue.toLowerCase());
  const html = renderBusinessAuditEmail(auditEmailReport);
  for (const text of [auditEmailReport.businessName, auditEmailReport.bigPicture, auditEmailReport.business.overview,
    auditEmailReport.whyThisMatters, auditEmailReport.illustrativeOpportunity, auditEmailReport.nextConversation,
    ...auditEmailReport.findings.flatMap((finding) => [finding.heading, finding.body])]) assert.ok(html.includes(text));
  assert.ok(html.includes(`background="cid:${AUDIT_EMAIL_IMAGE_CID}"`));
  assert.ok(html.includes(`background-image:url('cid:${AUDIT_EMAIL_IMAGE_CID}')`));
  assert.ok(html.includes(`<v:fill type="frame" src="cid:${AUDIT_EMAIL_IMAGE_CID}"`));
  assert.doesNotMatch(html, /<img\b/i, 'the hero image is behind the header copy, not in a separate image row');
  assert.equal((html.match(/width="40" valign="top"/g) || []).length, 3);
  assert.match(html, /https:\/\/www.inventtomorrow.pro\/free-audit\?book=1/);
  assert.doesNotMatch(html, /#527ff7|Start the semester|Activate now|display:grid|display:flex|var\(--|clamp\(/i);
  assert.ok(Buffer.byteLength(html, 'utf8') < 100_000);
  const homepageHero = readFileSync(new URL('../src/components/HeroSection.tsx', import.meta.url), 'utf8');
  assert.ok(homepageHero.includes("'/images/hero-cleaning-automation.jpg'"), 'reuse the first landing-page section artwork');
  const vercel = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
  assert.equal(vercel.functions['api/audit.ts'].includeFiles, 'public/images/hero-cleaning-automation.jpg');
});

test('business and AI text cannot inject markup, and long reports expand without truncation', () => {
  const report = structuredClone(auditEmailReport);
  report.businessName = 'A&B <img src=x onerror=alert(1)>';
  report.findings[2].heading = '"Heading" <script>alert(1)</script>';
  report.findings[2].body = 'A & B\nSecond line\n\n' + 'Long report text. '.repeat(500);
  const html = renderBusinessAuditEmail(report);
  assert.ok(html.includes('A&amp;B &lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('&quot;Heading&quot; &lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('A &amp; B<br>Second line'));
  assert.ok(html.includes('Long report text. '.repeat(500)));
  assert.doesNotMatch(html, /<script|<img src=x|text-overflow|line-clamp|max-height:(?!0)/i);
});

test('the email packages plain text, dynamic HTML and the unchanged image as matching parts', async (t) => {
  const mail = fakeMail(t);
  const html = renderBusinessAuditEmail(auditEmailReport);
  const text = 'Plain-text fallback with the complete report.';
  const result = await sendAuditReportEmail({ to: 'lead@example.com', submissionId: 'html-template-test', text, html }, mailSettings);
  assert.equal(result.sent, true);
  const [message] = mail.sent;
  assert.equal(message.text, text);
  assert.equal(message.html, html);
  assert.equal(message.attachments.length, 1);
  const [attachment] = message.attachments;
  assert.equal(attachment.cid, AUDIT_EMAIL_IMAGE_CID);
  assert.equal(attachment.contentType, 'image/jpeg');
  assert.equal(attachment.contentDisposition, 'inline');
  assert.deepEqual(attachment.content, image, 'image bytes are preserved exactly');
  assert.ok(html.includes(`cid:${AUDIT_EMAIL_IMAGE_CID}`), 'the HTML points at the attached image');
});

test('nodemailer turns the message into multipart MIME with the inline image and both text versions', async (t) => {
  const html = renderBusinessAuditEmail(auditEmailReport);
  const text = 'Plain-text fallback with the complete report.';
  const builder = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' });
  let mime = '';
  setMailTransportForTests(() => ({
    async sendMail(message) {
      mime = (await builder.sendMail(message)).message.toString('utf8');
      return { accepted: [message.to], rejected: [] };
    },
    async verify() { return true; }, close() {},
  }));
  t.after(() => setMailTransportForTests());
  assert.equal((await sendAuditReportEmail({ to: 'lead@example.com', submissionId: 'real-mime-test', text, html }, mailSettings)).sent, true);
  const [headers] = mime.split('\r\n\r\n');
  assert.match(headers, /From: "?Invent Tomorrow"? <reports@example.com>/);
  assert.match(headers, /To: lead@example.com/);
  assert.match(headers, /Subject: Your cleaning business audit - Invent Tomorrow/);
  assert.match(headers, /Content-Type: multipart\/alternative/);
  assert.match(mime, /Content-Type: text\/plain/);
  assert.match(mime, /Content-Type: multipart\/related/);
  assert.match(mime, /Content-Type: text\/html/);
  assert.match(mime, /Content-Type: image\/jpeg/);
  assert.ok(mime.includes(`Content-ID: <${AUDIT_EMAIL_IMAGE_CID}>`));
  assert.match(mime, /Content-Disposition: inline/);
  const encodedImage = mime.match(/Content-Disposition: inline[^\r]*\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/)[1];
  assert.deepEqual(Buffer.from(encodedImage, 'base64'), image, 'image bytes are preserved exactly');
});
