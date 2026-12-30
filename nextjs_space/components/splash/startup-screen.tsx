'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { strayRecoveryTarget } from '@/lib/recovery-shared';

const EDGE = '#000';
/** The intro video carries its own AAC audio track. */
const SRC = '/splash/intro.mp4';
/** Recovery links go straight to their form. */
const SKIP_PATHS = ['/auth/callback', '/reset-password'];

type Props = { onComplete?: () => void };
type Phase = 'starting' | 'waiting' | 'playing' | 'failed';

const describe = (err: unknown) => (err instanceof Error ? `${err.name}: ${err.message}` : String(err));

export function StartupSplash({ onComplete }: Props) {
  const [open, setOpen] = useState(true);
  const [phase, setPhase] = useState<Phase>('starting');
  const [problem, setProblem] = useState('');
  const videoRef = useRef<HTMLVideoElement>(null);
  const done = useRef(false);
  const started = useRef(false);
  const completeRef = useRef(onComplete);
  useEffect(() => { completeRef.current = onComplete; }, [onComplete]);

  const finish = useCallback(() => {
    if (done.current) return;
    done.current = true;
    completeRef.current?.();
    setOpen(false);
    const video = videoRef.current;
    if (!video) return;
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch (err) {
      console.warn('Splash video cleanup failed:', describe(err));
    }
  }, []);

  const markStarted = useCallback(() => {
    const video = videoRef.current;
    if (!video || done.current) return;
    started.current = true;
    video.classList.add('nexus-splash-live');
    setProblem('');
    setPhase('playing');
  }, []);

  /** Always plays with sound. Must run synchronously inside a click handler to satisfy autoplay rules. */
  const playWithSound = useCallback((fromGesture: boolean) => {
    const video = videoRef.current;
    if (!video || done.current) return;
    video.defaultMuted = false;
    video.muted = false;
    video.removeAttribute('muted');
    video.volume = 1;
    const fail = (err: unknown) => {
      if (done.current || started.current) return;
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError') return;
      if (name === 'NotAllowedError' && !fromGesture) {
        console.info('Splash audio needs a click before it can play.');
        setPhase('waiting');
        return;
      }
      console.error('Splash playback failed:', describe(err));
      setProblem(name === 'NotAllowedError' ? 'Your browser blocked playback. Try again or skip.' : 'The intro could not be played.');
      setPhase(name === 'NotAllowedError' ? 'waiting' : 'failed');
    };
    try {
      const attempt = video.play();
      if (attempt) attempt.then(markStarted, fail);
      else markStarted();
    } catch (err) {
      fail(err);
    }
  }, [markStarted]);

  function onVideoError() {
    const video = videoRef.current;
    if (!video || done.current) return;
    if (video.error?.code === MediaError.MEDIA_ERR_ABORTED) return;
    console.error(`Splash video ${SRC} failed to load:`, video.error?.code, video.error?.message || 'media error');
    setProblem('The intro could not be loaded.');
    setPhase('failed');
  }

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const { pathname, search, hash } = window.location;
    if (SKIP_PATHS.includes(pathname) || (pathname === '/magic-link' && /[?&](token|token_hash|code)=/.test(search)) || strayRecoveryTarget(pathname, search, hash) || /[#&](access_token|error_code)=/.test(hash)) {
      finish();
      return;
    }

    video.parentElement?.setAttribute('data-splash', 'live');
    if (video.error) onVideoError();
    else if (!video.paused && video.currentTime > 0) markStarted();
    else playWithSound(false);

    const watch = window.setInterval(() => {
      if (!started.current || done.current) return;
      const duration = video.duration;
      if (!Number.isFinite(duration) || duration < 1) return;
      if (video.ended || video.currentTime >= duration - 0.2) finish();
    }, 300);
    // Offer the start button even if the browser never settles the autoplay attempt.
    const offer = window.setTimeout(() => {
      if (!started.current && !done.current) setPhase((p) => (p === 'starting' ? 'waiting' : p));
    }, 2500);

    return () => {
      window.clearInterval(watch);
      window.clearTimeout(offer);
    };
  }, [finish, markStarted, playWithSound]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-label="Startup"
      data-splash="4"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        zIndex: 2147483000,
        isolation: 'isolate',
        pointerEvents: 'auto',
        margin: 0,
        padding: 0,
        overflow: 'hidden',
        backgroundColor: '#000',
      }}
    >
      <style>{`
        [data-splash] video::-webkit-media-controls,
        [data-splash] video::-webkit-media-controls-enclosure,
        [data-splash] video::-webkit-media-controls-panel,
        [data-splash] video::-webkit-media-controls-play-button,
        [data-splash] video::-webkit-media-controls-start-playback-button,
        [data-splash] video::-webkit-media-controls-overlay-play-button {
          display: none !important;
          opacity: 0 !important;
          -webkit-appearance: none;
          pointer-events: none;
        }
        html[data-native-app="1"] [data-splash] {
          right: 0 !important;
          bottom: 0 !important;
          width: 100% !important;
          height: 100% !important;
          z-index: 200 !important;
          background-color: #050B14 !important;
        }
        html[data-native-app="1"] [data-splash] video {
          top: 50% !important;
          left: 50% !important;
          transform: translate(-50%, -50%) !important;
          width: max(calc(100vw * 0.686375), calc(100vh * 1.2206666667)) !important;
          height: max(calc(100vh * 0.686375), calc(100vw * 0.3860859375)) !important;
          max-width: none !important;
          margin: 0 !important;
          object-fit: fill !important;
          object-position: center !important;
          background-color: #050B14 !important;
        }
      `}</style>
      <video
        ref={videoRef}
        src={SRC}
        controls={false}
        playsInline
        preload="auto"
        onPlaying={markStarted}
        onEnded={() => { if (started.current) finish(); }}
        onError={onVideoError}
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          width: '100%',
          height: '100%',
          margin: 0,
          objectFit: 'cover',
          objectPosition: 'center',
          backgroundColor: EDGE,
          opacity: phase === 'playing' ? undefined : 0,
          pointerEvents: 'none',
        }}
      />
      {phase === 'waiting' && (
        <button
          type="button"
          autoFocus
          onClick={() => playWithSound(true)}
          className="flex flex-col items-center justify-center gap-4 text-white outline-none"
          style={{ position: 'absolute', inset: 0, zIndex: 5, width: '100%', height: '100%', cursor: 'pointer', pointerEvents: 'auto', touchAction: 'manipulation' }}
        >
          <span className="font-display text-3xl font-bold tracking-tight">NexusAI</span>
          <span className="rounded-full bg-violet-600 px-6 py-3 text-sm font-semibold shadow-lg shadow-violet-900/50">Tap to enter with sound</span>
          {problem && <span role="alert" className="px-6 text-sm text-rose-300">{problem}</span>}
        </button>
      )}
      {phase === 'failed' && (
        <div className="flex flex-col items-center justify-center gap-4 text-white" style={{ position: 'absolute', inset: 0, zIndex: 5 }}>
          <p role="alert" className="text-sm text-white/80">{problem}</p>
          <button type="button" onClick={finish} className="rounded-full bg-violet-600 px-6 py-3 text-sm font-semibold">Continue</button>
        </div>
      )}
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); finish(); }}
        className="rounded-full bg-white/15 px-4 py-2 text-xs font-semibold text-white backdrop-blur-sm"
        style={{ position: 'absolute', bottom: 40, right: 20, zIndex: 10, pointerEvents: 'auto', touchAction: 'manipulation' }}
      >
        Skip
      </button>
    </div>
  );
}
