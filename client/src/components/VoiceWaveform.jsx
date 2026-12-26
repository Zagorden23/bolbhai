import { useEffect, useRef, useState } from 'react';

const IDLE_BARS = [0.22, 0.34, 0.28, 0.34, 0.22];

/** Five bars that follow the real loudness of `stream`, the microphone of the voice call. Calm without one. */
export default function VoiceWaveform({ stream = null }) {
  const [bars, setBars] = useState(IDLE_BARS);
  const rafRef = useRef(0);

  useEffect(() => {
    if (!stream?.getAudioTracks?.().length) {
      setBars(IDLE_BARS);
      return undefined;
    }
    let audio;
    try {
      audio = new (window.AudioContext || window.webkitAudioContext)();
      audio.resume?.().catch(() => {});
      const analyser = audio.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      audio.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(data);
        setBars([1, 3, 6, 10, 15].map((i) => Math.min(1, 0.18 + (data[i] / 255) * 1.15)));
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch {
      audio?.close?.().catch(() => {});
      setBars(IDLE_BARS);
      return undefined;
    }
    return () => {
      cancelAnimationFrame(rafRef.current);
      audio.close().catch(() => {});
    };
  }, [stream]);

  return (
    <span className={`sd-wave is-compact ${stream ? 'is-live' : ''}`} aria-hidden="true">
      {bars.map((h, i) => (
        <i key={i} style={{ transform: `scaleY(${h.toFixed(2)})` }} />
      ))}
    </span>
  );
}
