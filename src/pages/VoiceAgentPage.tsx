import { useEffect, useRef, useState } from 'react';
import { PAGE_META } from '../content/pages';
import { usePageMeta } from '../hooks/usePageMeta';
import { createOrbAnimator, type OrbAnimator } from '../voice/orbRenderer';
import { buttonLabel, createVoiceSession, statusText, type VoiceSession, type VoiceView } from '../voice/voiceSession';
import styles from './VoiceAgentPage.module.css';

const IDLE: VoiceView = { state: 'idle', error: null };

// A direct-visit page: no navigation, no footer, not indexed. One ring and one button.
export function VoiceAgentPage() {
  usePageMeta(PAGE_META.voiceAgent);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sessionRef = useRef<VoiceSession | null>(null);
  const [view, setView] = useState<VoiceView>(IDLE);

  useEffect(() => {
    let orb: OrbAnimator | null = null;
    const session = createVoiceSession((next) => {
      setView(next);
      orb?.setState(next.state);
    });
    orb = createOrbAnimator(canvasRef.current, { readAudio: () => session.readAudio() });
    sessionRef.current = session;
    return () => {
      session.destroy();
      orb?.destroy();
      sessionRef.current = null;
    };
  }, []);

  const showingError = view.state === 'idle' && view.error !== null;
  return (
    <div className={styles.experience} data-state={view.state} data-error={String(showingError)}>
      <h1 className="sr-only">Voice agent demo</h1>
      <div className={styles.circle} aria-hidden="true">
        <div className={styles.field}>
          <canvas ref={canvasRef} className={styles.canvas} />
          <div className={styles.fallback} />
        </div>
      </div>
      <button
        type="button"
        className={styles.start}
        aria-pressed={view.state !== 'idle'}
        aria-describedby="voice-status"
        title={showingError ? view.error?.message : ''}
        onClick={() => sessionRef.current?.toggle()}
      >
        <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
          <g className={styles.mic}>
            <rect x="9" y="2.5" width="6" height="12" rx="3" />
            <path d="M5 10v1.5a7 7 0 0 0 14 0V10M12 18.5V22" />
          </g>
          <rect className={styles.stop} x="6" y="6" width="12" height="12" rx="3" fill="currentColor" stroke="none" />
        </svg>
        <span>{buttonLabel(view)}</span>
      </button>
      <span id="voice-status" className="sr-only" role="status" aria-live="polite">
        {statusText(view)}
      </span>
    </div>
  );
}
