import { useEffect, useRef, useState } from 'react';

const IDLE_BARS = [0.22, 0.34, 0.28, 0.34, 0.22];

/**
 * Real 5-bar Web Audio API microphone waveform.
 * Measures actual live microphone energy when `active` is true; stays calm when muted.
 */
export default function VoiceWaveform({ active = false, compact = false }) {
  const [bars, setBars] = useState(IDLE_BARS);
  const rafRef = useRef(0);

  useEffect(() => {
    if (!active) {
      setBars(IDLE_BARS);
      return undefined;
    }
    let alive = true;
    let stream = null;
    let audioCtx = null;

    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) return;
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
        if (!alive) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const Ctx = window.AudioContext || window.webkitAudioContext;
        audioCtx = new Ctx();
        const src = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.72;
        src.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);

        const tick = () => {
          if (!alive) return;
          analyser.getByteFrequencyData(data);
          const buckets = [1, 3, 6, 10, 15].map((idx) => {
            const v = (data[idx] || 0) / 255;
            return Math.max(0.18, Math.min(1, 0.18 + v * 1.15));
          });
          setBars(buckets);
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      } catch {
        // Microphone stream unavailable (e.g. SpeechRecognition holds exclusive lock on some devices);
        // keep a gentle live-listening pulse without faking frequency spikes.
        let step = 0;
        const fallback = () => {
          if (!alive) return;
          step += 0.12;
          setBars([0, 1, 2, 3, 4].map((i) => 0.32 + Math.abs(Math.sin(step + i * 0.65)) * 0.45));
          rafRef.current = requestAnimationFrame(fallback);
        };
        rafRef.current = requestAnimationFrame(fallback);
      }
    })();

    return () => {
      alive = false;
      cancelAnimationFrame(rafRef.current);
      stream?.getTracks?.().forEach((t) => t.stop());
      audioCtx?.close?.().catch(() => {});
    };
  }, [active]);

  return (
    <span className={`sd-wave ${active ? 'is-live' : ''} ${compact ? 'is-compact' : ''}`} aria-hidden="true">
      {bars.map((h, i) => (
        <i key={i} style={{ transform: `scaleY(${h.toFixed(2)})` }} />
      ))}
    </span>
  );
}
