import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { beforeEach, test } from 'node:test';
// Plain Node, as in production: no bundler resolves these.
import handler from '../api/voiceagent.ts';
import { AGENT, createSettings, handleVoiceAgent, resetVoiceAgentLimits } from '../server/voiceAgent.ts';
import { VOICE_AGENT_PATH, VOICE_AUDIO } from '../src/voice/config.ts';

const KEY = 'test-secret-only';
const env = { DEEPGRAM_API_KEY: KEY };
const siteHeaders = { origin: 'https://www.example.com', host: 'www.example.com', 'sec-fetch-site': 'same-origin' };
const post = (headers = siteHeaders, ip = '203.0.113.7') => ({ method: 'POST', headers, ip });
const granting = (calls = []) => async (url, init) => {
  calls.push({ url, init });
  return Response.json({ access_token: 'short-lived-token', expires_in: 120 });
};

beforeEach((t) => {
  resetVoiceAgentLimits();
  t.mock.method(console, 'warn', () => {});
});

test('only a POST is answered, so the startup check and stray visitors get a 405', async () => {
  let contacted = false;
  const result = await handleVoiceAgent({ method: 'GET', headers: {}, ip: 'x' }, env, async () => { contacted = true; return Response.json({}); });
  assert.equal(result.status, 405);
  assert.equal(result.allow, 'POST');
  assert.equal(contacted, false);
});

test('a page on another site cannot ask for a session', async () => {
  let contacted = false;
  const fetchImpl = async () => { contacted = true; return Response.json({}); };
  for (const headers of [
    { ...siteHeaders, origin: 'https://attacker.example' },
    { ...siteHeaders, 'sec-fetch-site': 'cross-site' },
    { host: 'www.example.com' },
    { origin: 'not a url', host: 'www.example.com' },
    { origin: 'https://www.example.com' },
  ]) assert.equal((await handleVoiceAgent(post(headers), env, fetchImpl)).status, 403, JSON.stringify(headers));
  assert.equal(contacted, false);
});

test('behind a proxy the forwarded host is the one compared with the origin', async () => {
  const headers = { origin: 'https://www.example.com', host: 'internal-1234.vercel.internal', 'x-forwarded-host': 'www.example.com' };
  assert.equal((await handleVoiceAgent(post(headers), env, granting())).status, 200);
});

test('without a Deepgram key the endpoint fails closed and never calls out', async () => {
  let contacted = false;
  for (const missing of [{}, { DEEPGRAM_API_KEY: '' }, { DEEPGRAM_API_KEY: '   ' }]) {
    const result = await handleVoiceAgent(post(), missing, async () => { contacted = true; return Response.json({}); });
    assert.equal(result.status, 503);
  }
  assert.equal(contacted, false);
});

test('a session gets a two minute token and the agent settings, and the account key stays on the server', async () => {
  const calls = [];
  const result = await handleVoiceAgent(post(), env, granting(calls));
  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.deepgram.com/v1/auth/grant');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.Authorization, `Token ${KEY}`);
  assert.deepEqual(JSON.parse(calls[0].init.body), { ttl_seconds: 120 });
  assert.equal(result.body.token, 'short-lived-token');
  assert.equal(result.body.expiresIn, 120);
  assert.deepEqual(result.body.audio, VOICE_AUDIO);
  assert.deepEqual(result.body.settings, createSettings());
  assert.ok(!JSON.stringify(result.body).includes(KEY), 'the response must not contain the account key');
});

test('Deepgram refusing, failing or being unreachable gives a plain error with no key or upstream detail', async () => {
  const failures = [
    async () => new Response(JSON.stringify({ err_msg: KEY }), { status: 403 }),
    async () => new Response('', { status: 500 }),
    async () => Response.json({ expires_in: 120 }),
    async () => { throw new Error(KEY); },
  ];
  for (const fetchImpl of failures) {
    const result = await handleVoiceAgent(post(), env, fetchImpl);
    assert.equal(result.status, 502);
    assert.ok(!JSON.stringify(result.body).includes(KEY));
    assert.match(result.body.error, /not available/);
  }
});

test('one visitor cannot start unlimited sessions', async () => {
  const fetchImpl = granting();
  for (let i = 0; i < 10; i++) assert.equal((await handleVoiceAgent(post(), env, fetchImpl)).status, 200);
  assert.equal((await handleVoiceAgent(post(), env, fetchImpl)).status, 429);
  assert.equal((await handleVoiceAgent(post(siteHeaders, '198.51.100.9'), env, fetchImpl)).status, 200, 'another visitor is unaffected');
});

test('the settings fix the voice, models, audio format and prompt', () => {
  const settings = createSettings();
  assert.deepEqual(settings.audio, { input: { encoding: 'mulaw', sample_rate: 8000 }, output: { encoding: 'mulaw', sample_rate: 8000, container: 'none' } });
  assert.deepEqual(VOICE_AUDIO, { encoding: 'mulaw', sampleRate: 8000 });
  assert.equal(settings.agent.speak.provider.model, 'flux-hannah-en');
  assert.equal(settings.agent.speak.provider.version, 'v2');
  assert.equal(settings.agent.listen.provider.model, 'flux-general-en');
  assert.deepEqual(settings.agent.think.provider, { type: 'deepgram', model: 'think-fast', temperature: 0.6, voice_prompt_opt_out: false });
  assert.equal(settings.agent.think.prompt, AGENT.prompt);
  assert.equal(settings.agent.greeting, AGENT.greeting);
  assert.deepEqual(settings.agent.think_live.provider.restricted_terms, ['human', 'transfer']);
  assert.equal(settings.agent.think_live.provider.version, 'v1');
  assert.ok(!JSON.stringify(settings).includes('apiKey'));
});

test('the Vercel entry point answers a GET with 405 and never caches or indexes its answer', async () => {
  const headers = {};
  let status; let body;
  const res = { status(code) { status = code; return res; }, setHeader(name, value) { headers[name] = value; }, json(value) { body = value; } };
  await handler({ method: 'GET', headers: {} }, res);
  assert.equal(status, 405);
  assert.equal(headers.Allow, 'POST');
  assert.equal(headers['Cache-Control'], 'no-store');
  assert.match(headers['X-Robots-Tag'], /noindex/);
  assert.ok(body.error);
});

test('the voice page alone may use the microphone and reach Deepgram, and is kept out of search by header', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  const rule = (source) => config.headers.find((entry) => entry.source === source);
  const value = (entry, key) => entry.headers.find((header) => header.key === key)?.value;
  const voice = rule(VOICE_AGENT_PATH);
  const site = config.headers.find((entry) => entry.source.startsWith('/((?!'));
  assert.ok(voice && site, 'both header rules exist');
  assert.match(site.source, new RegExp(`${VOICE_AGENT_PATH.slice(1)}\\$`), 'the site-wide rule leaves the voice page to its own rule');
  assert.match(value(voice, 'X-Robots-Tag'), /noindex/);
  assert.match(value(voice, 'Permissions-Policy'), /microphone=\(self\)/);
  assert.match(value(site, 'Permissions-Policy'), /microphone=\(\)/, 'every other page still blocks the microphone');
  assert.match(value(voice, 'Content-Security-Policy'), /connect-src[^;]*wss:\/\/agent\.deepgram\.com/);
  assert.ok(!value(site, 'Content-Security-Policy').includes('deepgram'), 'every other page still cannot reach Deepgram');
  // Apart from that one socket, the voice page is held to the same policy as the rest of the site.
  assert.equal(value(voice, 'Content-Security-Policy').replace(' wss://agent.deepgram.com', ''), value(site, 'Content-Security-Policy'));
  assert.ok(config.functions['api/voiceagent.ts'], 'the token endpoint has its own function settings');
});
