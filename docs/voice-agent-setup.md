# Voice assistant at /voiceagent

A live AI receptionist for cleaning businesses: one animated ring and one button, at `/voiceagent` on the same domain. It is a direct-visit page. It is not linked from the site, not in `sitemap.xml` or `llms.txt`, and marked `noindex` in the page and in the response header.

It was built as a standalone app (`C:\Users\Dev\voiceagent-cleaning\voice-studio`) and merged here with the same look and behaviour.

## How it works

Vercel functions cannot hold a WebSocket open, so the old server-side relay is replaced by a short token:

1. The visitor taps **Start conversation**. The page opens its audio device, then calls `POST /api/voiceagent`.
2. [api/voiceagent.ts](../api/voiceagent.ts) checks the request comes from this site, then trades `DEEPGRAM_API_KEY` for a Deepgram token that works for two minutes, and returns it with the agent's settings.
3. The browser opens the voice socket to `wss://agent.deepgram.com` with that token and sends the settings once the service says hello.

The account key never reaches the browser. The page cannot be used from another website (origin check), and one visitor can start at most 10 conversations per 10 minutes. A conversation ends by itself after 15 minutes so a forgotten tab cannot run up cost.

## Setup

1. In Vercel, add `DEEPGRAM_API_KEY` to the **Production** environment (and Preview if you want to test there). Import it from `.env.production.local`, which already holds it.
2. The key needs Voice Agent access and permission to create temporary tokens. Check with `POST https://api.deepgram.com/v1/auth/grant`.
3. Redeploy. Until the variable exists, the button answers "Connection unavailable".
4. Open `https://www.inventtomorrow.pro/voiceagent` and allow the microphone.

## Change what the agent says

The prompt, greeting and voice are in [server/voiceAgent.ts](../server/voiceAgent.ts) (`AGENT`). Edit, then release. The prompt's `SETTINGS` block still has template placeholders (`[AGENCY_NAME]`, `[BOOKING_LINK]`, hours, service area) to fill in before a demo. Anyone who opens the browser's network tab can read the prompt, so keep private information out of it.

## Why it stays out of search

- `<meta name="robots" content="noindex">` in the page, and `X-Robots-Tag: noindex, nofollow` on the response (`vercel.json`).
- Left out of `sitemap.xml`, `llms.txt` and the navigation.
- **Not blocked in `robots.txt` on purpose.** A blocked page cannot be crawled, so search engines never see its `noindex` and can still list the bare address. `scripts/verify-deployment.ts` fails the build if `robots.txt` ever mentions it.

## Headers

`vercel.json` gives `/voiceagent` its own header set, because the site-wide one blocks the microphone (`Permissions-Policy`) and any connection to Deepgram (`Content-Security-Policy`). The voice page allows only `microphone=(self)` and `wss://agent.deepgram.com`. Every other route is unchanged.

## Checks

`npm test` covers the token endpoint, the audio and orb code and the session controller (with a fake microphone and socket, never a paid session). `npm run build:vercel` also checks the built page is `noindex`, has no navigation, and is absent from the sitemap. The release script then confirms the live page and `/api/voiceagent` on the real domain.
