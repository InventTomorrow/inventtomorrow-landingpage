# Email delivery for audit reports and team notifications

Email is sent through the business mailbox's own SMTP server (Hostinger by
default). Google is no longer involved in email; the Google login is only used
for the lead spreadsheet, see [lead integrations setup](lead-integrations-setup.md).

The cleaning-business audit sends its complete report to the submitted lead
address. Contact requests, case-study unlocks and chat booking handoffs notify
the team. The existing `/api/audit` endpoint validates the questionnaire,
generates the report, and emails it in the supplied HTML design, with a
plain-text alternative. No general-purpose email endpoint is exposed.

## Report email design

`server/auditEmail.ts` renders the business profile, all three findings and every
remaining report section dynamically. It adapts the supplied
`semester-smart-tools.html` design with the exact website accent `#2077BC`,
numbered finding cards, and links to the site's existing free-call booking flow.
All business and model text is escaped; long content expands instead of being
clipped. Table layout and inline styles support email clients, with mobile styles
for smaller screens.

Typography matches the site: **Outfit** for headings and finding numbers, and
**DM Sans** for paragraphs, buttons and labels. Supported clients load the same
self-hosted WOFF2 files from the website. Clients that block custom fonts use
Arial/Helvetica; classic Outlook has an explicit fallback to avoid Times New Roman.
See the [email font support table](https://www.caniemail.com/features/css-at-font-face/).
Standalone previews embed the local font files so they also work offline.

The email reuses the unchanged first-section landing-page image,
`public/images/hero-cleaning-automation.jpg`, behind the header text and booking
button, like the website's opening section. The left side has a light gradient
for readable navy/blue text; the original JPEG remains unchanged. Outlook receives
a VML background fallback. There is no separate image row below the heading.
The email attaches the original JPEG inline with a matching Content-ID, so the HTML does not depend
on a hosted image URL or an unsupported data URI. The editable blue header,
buttons and numbering use the website blue. Vercel explicitly packages the JPEG
with the audit function.

Run `npm run preview:audit-email` to generate standalone local previews in
`output/audit-email/preview.html` and `preview-long.html`. These contain fictional
sample reports and embed the unchanged image for browser viewing. The preview
command sends no email.

## Connect the mailbox once

1. In Hostinger, create the mailbox that will send mail (for example
   `reports@inventtomorrow.pro`) under **Emails**, and note its password.
2. Add the settings below to the ignored `.env.local`. Hostinger's outgoing
   server is `smtp.hostinger.com`, SSL port `465` (or `587` with STARTTLS).
   Both are built in as defaults, so most setups only need the last two rows.
3. Restart the development server. Nothing is sent until you set a flag to `true`.

Sending uses an encrypted connection only; the app never falls back to plain text.
Never commit the password, paste it into chat, or add a `VITE_` prefix to it.

| Variable | Value |
| --- | --- |
| `MAIL_AUDIT_REPORTS_ENABLED` | `true` to email audit reports and scorecards |
| `MAIL_FORM_NOTIFICATIONS_ENABLED` | `true` for team notifications; if omitted, follows the flag above |
| `MAIL_SENDER_EMAIL` | The Hostinger mailbox address (also used as the SMTP login) |
| `SMTP_PASSWORD` | That mailbox's password |
| `MAIL_NOTIFICATION_EMAIL` | Optional team inbox; defaults to `MAIL_SENDER_EMAIL` |
| `SMTP_HOST` | Optional; defaults to `smtp.hostinger.com` |
| `SMTP_PORT` | Optional; `465` (default) or `587` |
| `SMTP_USER` | Optional login name when it differs from the sender address |

## Deploy

Add the same settings to the intended Vercel environment and redeploy. For this
repository, the existing live project is **inventtomorrow-cleaning** in the
**abdulhadi806s-projects** Vercel team, serving `www.inventtomorrow.pro`.
The similarly named `pro-dev7/inventtomorrow` project is a different site.
Import the private `.env.production.local` file into the correct project's
**Production** environment before deploying. Local env files do not update
Vercel automatically. The upload exclusions keep these files out of source
deployments; do not commit or upload them as application assets.

**Switching from Gmail:** the old `GMAIL_*` variables are no longer read. Add the
new ones in Vercel *before* deploying, otherwise forms report that the email could
not be sent. The old `GMAIL_*` variables can then be deleted from Vercel.

The existing `KOBOILLM_API_KEY` is still needed to generate audit reports. Leave
sending disabled in Preview/Development unless you intend those environments to
email submitted addresses. Setting a flag to `false` turns that delivery off.

For deliverability, make sure the domain's SPF, DKIM and DMARC records for
Hostinger mail are set in DNS (Hostinger shows them under the domain's email
settings); without them reports are more likely to land in spam.

## Contact and team notifications

`MAIL_NOTIFICATION_EMAIL` optionally selects the team inbox and defaults to
`MAIL_SENDER_EMAIL`. It is never read from a public request. The submitted
visitor email becomes the Reply-To header. Notifications contain contact details,
submission ID, relevant form data and allowlisted campaign tags. Chat handoffs
include recent conversation context; ordinary messages remain browser-local.

Forms acknowledge receipt only after the mail server accepts the notification.
Appointment times remain requests for the team to confirm, not automatic calendar
bookings. The legacy quick-audit and readiness modes email their results directly
to leads.

## Delivery behavior and verification

Each send opens an SMTP connection and hands over a UTF-8 multipart message (plain
text, HTML and the related inline image) under a 20-second deadline.
`reportEmailSent` becomes true only after the server lists the recipient as
accepted and rejects no one. This means acceptance by the mail server, not a
guarantee of inbox placement. A failed or unconfigured send leaves the report
preview available and the existing email notice awaiting confirmation; logs
contain a safe error code (`MAIL_AUTH_FAILED`, `MAIL_UNAVAILABLE`, ...), never
credentials or recipient details. There is no separate lead-storage acknowledgement.

Unchanged concurrent requests and confirmed sends share a bounded ten-minute
process cache keyed by sender, credentials, recipient, submission ID and report.
Failures may be retried. This is not a durable queue or cross-instance exactly-once
delivery: a restart, a different serverless instance, a new submission ID, or a
timeout after the server accepts a message can cause a repeated send. No automatic
retry is made after an ambiguous send failure.

The daily `/api/health` check logs in to the mailbox without sending anything and
warns in Slack if the password is rejected or the server cannot be reached.

Run `npm run lint` and `npm test`. Tests replace the mail server and the AI
provider, checking secret-safe failures, the MIME that is built, matching inline
image bytes, safe dynamic HTML, full-report content, duplicate requests, and
team-notification routing. For a live check after configuration, complete an
audit using an address you control and check the mailbox's Sent folder and the
recipient inbox. Automated checks do not send live mail.
