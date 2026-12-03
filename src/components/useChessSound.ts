import { useEffect, useRef, useState } from "react";
import type { PowerChessNetState } from "../shared/powerChess";

type Cue = "move" | "capture" | "castle" | "check" | "card" | "end";

/** Original synthesized cues; no downloaded samples. A context lives only while the table is open. */
export function useChessSound(state: PowerChessNetState, volume: number) {
  const [enabled, setEnabled] = useState(() => {
    try { return localStorage.getItem("pchess.sound") !== "off"; } catch { return true; }
  });
  const context = useRef<AudioContext | null>(null);
  const previous = useRef(state);
  useEffect(() => {
    const unlock = () => {
      try {
        context.current ??= new AudioContext();
        if (context.current.state === "suspended") void context.current.resume().catch(() => {});
      } catch { /* Audio is optional on browsers without Web Audio. */ }
    };
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      void context.current?.close().catch(() => {});
      context.current = null;
    };
  }, []);
  useEffect(() => {
    const old = previous.current;
    previous.current = state;
    const ctx = context.current;
    if (!enabled || volume <= 0 || !ctx || ctx.state !== "running" || old.game !== state.game) return;
    const entry = state.log.at(-1);
    let cue: Cue;
    if (state.status === "over" && old.status !== "over") cue = "end";
    else {
      if (!entry || JSON.stringify(entry) === JSON.stringify(old.log.at(-1))) return;
      cue = entry.card ? "card" : /[+#]/.test(entry.san ?? "") ? "check" : entry.san?.includes("x") ? "capture" : entry.san?.startsWith("O-O") ? "castle" : "move";
    }
    const tone = (hz: number, delay: number, duration: number, strength: number, wooden = false) => {
      const start = ctx.currentTime + delay;
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.type = wooden ? "triangle" : "sine";
      osc.frequency.setValueAtTime(hz, start);
      if (wooden) osc.frequency.exponentialRampToValueAtTime(hz * .38, start + duration);
      gain.gain.setValueAtTime(.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(.0001, strength * Math.min(1, volume)), start + .003);
      gain.gain.exponentialRampToValueAtTime(.0001, start + duration);
      osc.connect(gain); gain.connect(ctx.destination);
      osc.start(start); osc.stop(start + duration + .01);
      osc.onended = () => { osc.disconnect(); gain.disconnect(); };
    };
    if (cue === "move" || cue === "capture" || cue === "castle") {
      tone(cue === "capture" ? 230 : 340, 0, .09, .65, true);
      tone(1100, .004, .035, .12, true);
      if (cue !== "move") tone(280, cue === "castle" ? .12 : .055, .11, .45, true);
    } else {
      const notes = cue === "check" ? [660, 880] : cue === "card" ? [330, 495, 740] : [523, 659, 784, 1047];
      notes.forEach((hz, i) => tone(hz, i * .085, .22, .18));
    }
  }, [state, enabled, volume]);
  const toggle = () => setEnabled(value => {
    try { localStorage.setItem("pchess.sound", value ? "off" : "on"); } catch { /* Storage may be disabled. */ }
    return !value;
  });
  return { enabled, toggle };
}
