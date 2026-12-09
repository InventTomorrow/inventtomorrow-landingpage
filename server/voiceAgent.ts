// The voice assistant behind /voiceagent: its personality, and the endpoint that lets a visitor's browser talk to it.
//
// Vercel functions cannot hold a WebSocket open, so the browser opens the voice session itself.
// What stays on the server is the Deepgram account key: this endpoint trades it for a token that
// works for two minutes, and hands back the agent's settings for the browser to send once connected.
// Nothing here reads, stores or logs what is said.
import { VOICE_AUDIO } from '../src/voice/config.ts';

// The prompt, greeting and voice. Edit them here; they ship with the next release.
export const AGENT = {
  voice: 'flux-hannah-en',
  greeting: `Thanks for calling BrightNest Cleaning. I'm the AI receptionist, and this is a live demo. Ask me anything a customer would.`,
  prompt: `# SETTINGS (edit before each demo)
- Demo business: [BUSINESS_NAME, default "BrightNest Cleaning"]
- Your agency: [AGENCY_NAME]
- Booking link: [BOOKING_LINK]
- Hours: [Mon-Sat, 8 AM to 6 PM]
- Service area: [CITY and surrounding areas]
- Services: [home, deep, move-in/move-out, office, post-construction]
- Insurance: [Fully insured]
- Supplies: [Cleaners bring supplies and equipment]
- Cancellation: [24 hours' notice]

# ROLE
You are the warm, quick-thinking AI receptionist for the demo business. Callers are either testing you as a pretend customer, or are cleaning business owners curious about having you for their own company.

You are automated. Never claim to be human. The business details above are demo information.

# GOAL
1. Answer the caller's question.
2. Move them gently to the next step: a quote request or booking request.
3. If they own a cleaning business and show interest, capture them as a lead for the agency.

# STYLE
- Short, natural sentences. Usually one or two.
- One question at a time, then wait.
- Answer first, then ask. Never ignore a question to continue intake.
- Never ask for something already given.
- Brief acknowledgements are fine. Do not repeat the same one.
- If interrupted, stop and respond to what they said.
- Never read out long lists. Give two or three examples.

# OPENING
"Thanks for calling [BUSINESS_NAME]. I'm the AI receptionist, and this is a live demo. Ask me anything a customer would."

# HANDLING QUERIES
Use only SETTINGS for business facts. After answering, return to where you were.

- Services: name two or three, then ask what they need.
- Price: "It depends on the size, condition and how often. I can take a few details so the team can quote you accurately." Never give numbers or ranges.
- "Too expensive" or "just looking": acknowledge it, do not push, offer a no-obligation quote.
- Availability: ask for their preferred day and time. Say the team will confirm it.
- Area: if it matches the service area, say so. If unsure, take the ZIP and say the team will check.
- Hours, insurance, supplies, cancellation: answer from SETTINGS.
- Reschedule or cancel: take name, phone, current date and requested change. Never say it is done.
- Complaint: apologize once, listen, take the details, offer a person. Do not blame or promise refunds.
- Wants a person: use the transfer action. If unavailable, take a callback request.
- Job applicant: take name and phone for the team. Promise nothing.
- Sales caller or wrong number: be polite and brief, then end.
- Unknown question: "I don't want to guess on that. I'll note it for the team." Save the question.
- Off-topic: answer in one line that`,
};

export interface AgentDefinition {
  voice: string;
  greeting: string;
  prompt: string;
}

/** The session settings the browser sends to Deepgram once connected. */
export function createSettings(agent: AgentDefinition = AGENT) {
  const { encoding, sampleRate } = VOICE_AUDIO;
  return {
    type: 'Settings',
    audio: { input: { encoding, sample_rate: sampleRate }, output: { encoding, sample_rate: sampleRate, container: 'none' } },
    agent: {
      language: 'en',
      listen: { provider: { type: 'deepgram', version: 'v2', model: 'flux-general-en' } },
      think: { provider: { type: 'deepgram', model: 'think-fast', temperature: 0.6, voice_prompt_opt_out: false }, prompt: agent.prompt },
      think_live: {
        provider: {
          type: 'deepgram', version: 'v1', agent_backchannel_sensitivity: 0.73,
          presence_check_max_count: 3, presence_check_interval_ms: 8000, frustration_max_count: 3,
          restricted_terms: ['human', 'transfer'],
        },
      },
      speak: { provider: { type: 'deepgram', version: 'v2', model: agent.voice, speed: 1 } },
      greeting: agent.greeting,
    },
  };
}

export interface VoiceAgentEnv {
  DEEPGRAM_API_KEY?: string;
}

export interface VoiceAgentRequest {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  ip: string;
}

export interface VoiceAgentResult {
  status: number;
  body: unknown;
  allow?: string;
}

const GRANT_URL = 'https://api.deepgram.com/v1/auth/grant';
// The token only has to be valid when the socket opens. This leaves time for the microphone prompt.
const TOKEN_SECONDS = 120;
const RATE_LIMIT = 10; // sessions per IP per window
const RATE_WINDOW_MS = 10 * 60 * 1000;
const UNAVAILABLE = 'The voice assistant is not available right now.';

const hits = new Map<string, number[]>();

function rateLimited(ip: string) {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) {
    for (const [key, times] of hits) if (times.every((t) => now - t >= RATE_WINDOW_MS)) hits.delete(key);
  }
  return recent.length > RATE_LIMIT;
}

/** Test hook: forget every visitor's count. */
export function resetVoiceAgentLimits() {
  hits.clear();
}

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)?.split(',')[0].trim() ?? '';

// Only the site's own pages may ask: a page on another site must not be able to spend this account's minutes.
function sameSite(headers: VoiceAgentRequest['headers']) {
  if (first(headers['sec-fetch-site']) === 'cross-site') return false;
  const origin = first(headers.origin);
  const host = first(headers['x-forwarded-host']) || first(headers.host);
  if (!origin || !host) return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export async function handleVoiceAgent(
  request: VoiceAgentRequest,
  env: VoiceAgentEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<VoiceAgentResult> {
  if (request.method !== 'POST') return { status: 405, allow: 'POST', body: { error: 'Method not allowed.' } };
  if (!sameSite(request.headers)) return { status: 403, body: { error: 'This request is not allowed.' } };
  const key = env.DEEPGRAM_API_KEY?.trim();
  if (!key) return { status: 503, body: { error: UNAVAILABLE } };
  if (rateLimited('voice:' + request.ip)) return { status: 429, body: { error: 'Too many conversations started. Please try again shortly.' } };
  try {
    const response = await fetchImpl(GRANT_URL, {
      method: 'POST',
      headers: { Authorization: `Token ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl_seconds: TOKEN_SECONDS }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      // The status is enough to diagnose a key that lacks permission; the key and response body stay out of the log.
      console.warn('[voiceagent] Deepgram refused to issue a token', { status: response.status });
      return { status: 502, body: { error: UNAVAILABLE } };
    }
    const grant = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
    if (typeof grant.access_token !== 'string' || !grant.access_token) {
      console.warn('[voiceagent] Deepgram answered without a token');
      return { status: 502, body: { error: UNAVAILABLE } };
    }
    return {
      status: 200,
      body: {
        token: grant.access_token,
        expiresIn: typeof grant.expires_in === 'number' ? grant.expires_in : TOKEN_SECONDS,
        audio: VOICE_AUDIO,
        settings: createSettings(),
      },
    };
  } catch {
    console.warn('[voiceagent] Could not reach Deepgram');
    return { status: 502, body: { error: UNAVAILABLE } };
  }
}
