/// <reference types="node" />
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { escapeHtml, getOutputFile, getSitePages } from '../src/utils/seo';
import { OPTIMIZED_IMAGES } from '../src/content/optimizedImages';
import { SERVICE_IMAGES } from '../src/content/serviceImages';
import { getPageKey } from '../src/utils/pageModules';
import { AUDIT_ADS_PATH, AUDIT_PATH, BOOKING_PATH } from '../src/utils/navigation';
import { VOICE_AGENT_PATH } from '../src/voice/config';
import { LEGAL_DOCS } from '../src/content/legal';

// Verify the actual production artifacts, not just a successful Vite compilation.
const output = path.resolve('dist');
const pages = getSitePages();
const manifest = JSON.parse(await readFile(path.join(output, '.vite', 'manifest.json'), 'utf8'));
const release = JSON.parse(await readFile(path.join(output, 'release.json'), 'utf8'));
const vercel = JSON.parse(await readFile('vercel.json', 'utf8'));
const securityPolicies = vercel.headers.flatMap((rule: { headers: { key: string; value: string }[] }) =>
  rule.headers.filter((header) => header.key === 'Content-Security-Policy').map((header) => header.value),
);
assert.ok(securityPolicies.length > 0, 'Missing production security policies');
assert.equal(release.schemaVersion, 1);
assert.equal(release.auditExperience, 'cleaning-business-audit-v1');
assert.ok(release.commitSha === 'local' || /^[a-f0-9]{40}$/i.test(release.commitSha));
for (const { meta } of pages) {
  const html = await readFile(path.join(output, getOutputFile(meta.path)), 'utf8');
  const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/)?.[1] ?? '';
  assert.equal((html.match(/gtag\/js\?id=G-63W5M8LPCP/g) ?? []).length, 1, `${meta.path}: expected one Google tag loader`);
  assert.ok(head.includes('https://www.googletagmanager.com/gtag/js?id=G-63W5M8LPCP'), `${meta.path}: Google tag missing from head`);
  assert.ok(head.includes("gtag('config', 'G-63W5M8LPCP')"), `${meta.path}: Google tag is loaded but never configured`);
  const bootstrap = head.match(/<script>([\s\S]*?window\.dataLayer[\s\S]*?)<\/script>/)?.[1];
  assert.ok(bootstrap, `${meta.path}: Google bootstrap missing`);
  // Browsers normalize HTML line endings before checking inline script hashes.
  const bootstrapHash = createHash('sha256').update(bootstrap.replace(/\r\n?/g, '\n')).digest('base64');
  for (const policy of securityPolicies) {
    const directives = new Map<string, string[]>(policy.split(';').map((part: string) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }));
    assert.ok(directives.get('script-src')?.includes(`'sha256-${bootstrapHash}'`), `${meta.path}: CSP blocks Google bootstrap`);
    assert.ok(directives.get('script-src')?.includes('https://www.googletagmanager.com'), 'CSP blocks Google scripts');
    for (const directive of ['img-src', 'connect-src']) {
      assert.ok(directives.get(directive)?.includes('https://*.google-analytics.com'), `CSP blocks Analytics ${directive}`);
      assert.ok(directives.get(directive)?.includes('https://www.googletagmanager.com'), `CSP blocks Tag Manager ${directive}`);
    }
  }
  assert.ok(html.includes(`<title>${escapeHtml(meta.title)}</title>`), `${meta.path}: incorrect title`);
  assert.ok(html.includes(`content="${escapeHtml(meta.description)}"`), `${meta.path}: missing description`);
  assert.ok(html.includes('id="root" data-prerendered'), `${meta.path}: missing prerendered content`);
  assert.ok(html.includes(`<meta name="deployment-commit" content="${release.commitSha}"`), `${meta.path}: incorrect deployment commit`);
  assert.equal((html.match(/<h1\b/g) ?? []).length, 1, `${meta.path}: expected one main heading`);
  assert.ok(!html.includes('Loading the site'), `${meta.path}: blocking loading screen returned`);
  assert.ok(!html.includes('id="app-bootstrap"'), `${meta.path}: startup loader must not cover prerendered content`);
  assert.ok(!html.includes('fonts.googleapis.com'), `${meta.path}: external render-blocking font stylesheet returned`);
  const entry = manifest[`src/pages/${getPageKey(meta.path)}.tsx`];
  assert.ok(entry && html.includes(`href="/${entry.file}"`), `${meta.path}: current route is not preloaded`);
}
const home = await readFile(path.join(output, 'index.html'), 'utf8');
assert.ok(!/<h1[^>]*style="[^"]*opacity:0/.test(home), 'The first heading must be visible before hydration');
assert.ok(!home.includes('href="/' + manifest['src/pages/HomeSections.tsx'].file + '"'), 'Below-fold code must not be a critical preload');
assert.ok(!/href="\/assets\/lenis-[^"]+\.js"/.test(home), 'Desktop scroll easing must not be a critical preload');
const fonts = [...home.matchAll(/href="(\/fonts\/[^" ]+\.woff2)"/g)];
assert.equal(fonts.length, 2, 'Preload the two local font families');
for (const [, source] of fonts) {
  const font = await readFile(path.join(output, source));
  assert.equal(font.subarray(0, 4).toString(), 'wOF2', `Invalid local font: ${source}`);
}
const notFound = await readFile(path.join(output, '404.html'), 'utf8');
assert.ok(notFound.includes('content="noindex"'), '404 page must not be indexed');
const ads = await readFile(path.join(output, getOutputFile(AUDIT_ADS_PATH)), 'utf8');
const audit = await readFile(path.join(output, getOutputFile(AUDIT_PATH)), 'utf8');
const adsHeader = ads.match(/<header\b[^>]*>([\s\S]*?)<\/header>/)?.[1];
assert.ok(adsHeader, 'Ads page must have a header');
assert.ok(adsHeader.includes('alt="Invent Tomorrow"'), 'Ads header must display the logo');
assert.ok(!/<button\b|<nav\b/.test(adsHeader), 'Ads header must contain only the linked logo');
assert.equal((adsHeader.match(/<a\b/g) ?? []).length, 1, 'Ads header must contain only one brand link');
assert.ok(!/<nav\b|<footer\b|Run My Audit|Open menu/i.test(ads), 'Ads page must omit navigation, audit CTA and footer');
// The legal strip (privacy, terms, SMS consent) is required next to SMS consent; nothing else may lead away.
const legalPaths = new Set(LEGAL_DOCS.map((doc) => doc.path));
const adsLinks = [...ads.matchAll(/<a\b[^>]*href="(\/(?!\/)[^"#?]*)/g)].map(([, href]) => href);
assert.ok(adsLinks.every((href) => href === '/' || legalPaths.has(href)), `Ads page must link only to its brand home and legal pages, found: ${adsLinks.join(', ')}`);
assert.ok(ads.includes('content="noindex"'), 'Ads page must not be indexed');
assert.ok(!ads.includes('book=1') && !ads.includes('aria-label="Free audit request"'), 'Ads page must offer only the audit until the report is shown');
for (const html of [ads, audit]) {
  assert.ok(html.includes('Cleaning Business Audit'), 'Both audit pages must describe the cleaning-business audit');
  assert.ok(html.replaceAll('<!-- -->', '').includes('Answer 17 quick questions'), 'Both audit pages must introduce the complete questionnaire');
  assert.ok(/<button[^>]*>Start my free audit<\/button>/.test(html), 'Both audit pages must start the questionnaire');
  assert.ok(!html.includes('id="audit-chat-input"'), 'The old chat composer must not replace the questionnaire');
  for (const stage of ['Your Business', 'Missed Calls &amp; Response Time', 'Follow-Ups &amp; Unused Leads', 'Business Value &amp; Readiness']) {
    assert.ok(html.includes(stage), `Missing audit topic: ${stage}`);
  }
}
assert.ok(/<nav\b/.test(audit), 'Regular audit page must retain its navigation');
assert.ok(!/<footer\b/.test(audit), 'Regular audit page must retain its pinned layout without a footer');
// The voice assistant is a direct-visit page: reachable, but never indexed, linked or listed.
const voice = await readFile(path.join(output, getOutputFile(VOICE_AGENT_PATH)), 'utf8');
assert.ok(voice.includes('content="noindex"'), 'Voice agent page must not be indexed');
assert.ok(!voice.includes('rel="canonical"'), 'Voice agent page must not advertise a canonical address');
assert.ok(!/<nav\b|<footer\b|<header\b/.test(voice), 'Voice agent page must omit the site navigation and footer');
assert.equal((voice.match(/<button\b/g) ?? []).length, 1, 'Voice agent page must have exactly one control');
for (const worklet of ['capture-worklet.js', 'playback-worklet.js', 'playback-buffer.js']) {
  assert.ok((await stat(path.join(output, 'voice', worklet))).size > 0, `Missing voice audio worklet: ${worklet}`);
}
const contact = await readFile(path.join(output, 'contact', 'index.html'), 'utf8');
assert.ok(contact.includes('id="book-or-message"') && contact.includes('aria-label="Free audit request"'), 'Existing booking links must lead to the audit form');
for (const field of ['name', 'businessName', 'email', 'phone', 'description', 'appointment datetime', 'appointmentTimeZone']) {
  assert.ok(contact.includes(`name="${field}"`), `Audit form missing ${field}`);
}
assert.ok(contact.includes('aria-label="Choose appointment date and time"'), 'The custom appointment selector must be present');
assert.ok(!contact.includes('type="datetime-local"'), 'The browser datetime picker must not return');
assert.ok(/<input(?=[^>]*name="appointment datetime")(?=[^>]*type="hidden")[^>]*>/.test(contact), 'The custom selector must submit one combined datetime');
assert.ok(/<input(?=[^>]*name="appointmentTimeZone")(?=[^>]*value="America\/New_York")[^>]*>/.test(contact), 'Appointments must default to US Eastern Time');
assert.ok(!contact.includes('<select'), 'The appointment time zone must remain hidden');
assert.ok(contact.includes(`href="${BOOKING_PATH}"`), 'The contact CTA must still target the booking section');
for (const html of [ads, audit, contact]) {
  assert.ok(!/calendly\.com|<iframe\b/i.test(html), 'Audit and contact pages must not contain the removed calendar');
}
for (const file of ['sitemap.xml', 'llms.txt', 'robots.txt']) {
  const content = await readFile(path.join(output, file), 'utf8');
  assert.ok(content.length > 0, `${file}: missing or empty`);
  if (file !== 'robots.txt') assert.ok(!content.includes(AUDIT_ADS_PATH), `${file}: ads page must be direct-only`);
  if (file !== 'robots.txt') assert.ok(!content.includes(VOICE_AGENT_PATH), `${file}: voice agent page must be direct-only`);
  // A Disallow would hide the page's noindex from search engines, which can then list the bare address anyway.
  else assert.ok(!content.includes(VOICE_AGENT_PATH), 'robots.txt must not block the voice agent page: crawlers could then never see its noindex');
}
const assets = await readdir(path.join(output, 'assets'));
assert.ok(assets.some((file) => file.endsWith('.js')), 'Client JavaScript was not generated');
assert.ok(assets.some((file) => file.endsWith('.css')), 'Client CSS was not generated');
// Responsive image URLs must exist in the deployed output, including every srcset size.
const imageFiles = new Set(Object.values(OPTIMIZED_IMAGES).flatMap((image) => [
  image.src,
  ...image.srcSet.split(', ').map((candidate) => candidate.split(' ')[0]),
]));
for (const source of imageFiles) {
  assert.ok(source.startsWith('/images/optimized/') && /-\d+-[a-f0-9]{12}\.webp$/.test(source), `Unversioned optimized image: ${source}`);
  assert.ok((await stat(path.join(output, source))).size > 0, `Missing image variant: ${source}`);
}
console.log(`Deployment artifacts verified: ${pages.length} prerendered pages, 404, sitemap, llms.txt, robots.txt and client assets.`);
console.log(`Verified ${imageFiles.size} responsive image files.`);
let serviceImageCount = 0;
for (const [route, image] of Object.entries(SERVICE_IMAGES)) {
  const html = await readFile(path.join(output, getOutputFile(route)), 'utf8');
  assert.ok(html.includes(`src="${image.src}"`), `${route}: missing service hero image`);
  assert.ok(html.includes(`src="${image.thumbnail}"`), `${route}: wrong dropdown image`);
  assert.ok(!html.includes('services-menu-feature-v2.webp'), `${route}: generic dropdown image returned`);
  for (const source of image.srcSet.split(', ').map((candidate) => candidate.split(' ')[0])) {
    assert.ok((await stat(path.join(output, source))).size > 0, `Missing service image: ${source}`);
    serviceImageCount++;
  }
}
console.log(`Verified ${serviceImageCount} generated image sizes matched to ${Object.keys(SERVICE_IMAGES).length} service pages.`);
