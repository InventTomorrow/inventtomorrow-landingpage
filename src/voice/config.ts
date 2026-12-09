// Shared by the browser and the token endpoint (server/voiceAgent.ts), so the two cannot drift apart.

/** Where the voice assistant page lives. Direct visits only: it is not linked, indexed or in the sitemap. */
export const VOICE_AGENT_PATH = '/voiceagent';

/** The endpoint that hands the browser a short-lived token and the agent's settings. */
export const VOICE_API_PATH = '/api/voiceagent';

/** Deepgram's Voice Agent socket. Think Fast runs only on this global endpoint. */
export const VOICE_AGENT_URL = 'wss://agent.deepgram.com/v1/agent/converse';

/**
 * 8 kHz mu-law uses a sixth of the data of 24 kHz PCM, so speech keeps up on weak connections.
 * The browser opens its audio device at this rate before the server is asked anything, because
 * Safari only allows audio to start inside the tap that asked for it.
 */
export const VOICE_AUDIO = { encoding: 'mulaw', sampleRate: 8000 } as const;

/** A tab left open must not keep a paid session running for ever. */
export const VOICE_SESSION_LIMIT_MS = 15 * 60 * 1000;
