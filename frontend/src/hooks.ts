import { useCallback, useEffect, useRef, useState } from "react";
import { LANGS, type Lang } from "./i18n";
import { getUserMediaError, MIME_TYPES, recognitionError, SpeechRecognitionCtor, startSpeaking, stopSpeaking, type MicError, type Recognition, type SpeakResult } from "./voice";

export type { MicError, SpeakResult };
const MAX_SECONDS = 60;

/** Records one clip on demand. Never records without an explicit start() call. */
export function useRecorder(onComplete: (blob: Blob) => void) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const rec = useRef<{ recorder: MediaRecorder; stream: MediaStream; ctx: AudioContext; timer: number; cancelled: boolean } | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const cleanup = useCallback(() => {
    const r = rec.current;
    if (!r) return;
    clearInterval(r.timer);
    r.stream.getTracks().forEach((t) => t.stop()); // releases the mic indicator
    r.ctx.close().catch(() => {});
    rec.current = null;
    setRecording(false);
    setAnalyser(null);
  }, []);

  const start = useCallback(async (): Promise<MicError | null> => {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") return "unsupported";
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      return getUserMediaError(e);
    }
    const mimeType = MIME_TYPES.find((m) => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    const chunks: Blob[] = [];
    const ctx = new AudioContext();
    const node = ctx.createAnalyser();
    node.fftSize = 64;
    ctx.createMediaStreamSource(stream).connect(node);

    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      const cancelled = rec.current?.cancelled;
      cleanup();
      if (!cancelled) onCompleteRef.current(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
    };
    const startedAt = Date.now();
    const timer = window.setInterval(() => {
      const s = Math.floor((Date.now() - startedAt) / 1000);
      setSeconds(s);
      if (s >= MAX_SECONDS && recorder.state === "recording") recorder.stop();
    }, 250);
    rec.current = { recorder, stream, ctx, timer, cancelled: false };
    recorder.start();
    setSeconds(0);
    setAnalyser(node);
    setRecording(true);
    return null;
  }, [cleanup]);

  const stop = useCallback(() => {
    if (rec.current?.recorder.state === "recording") rec.current.recorder.stop();
  }, []);

  const cancel = useCallback(() => {
    if (!rec.current) return;
    rec.current.cancelled = true;
    if (rec.current.recorder.state === "recording") rec.current.recorder.stop();
    else cleanup();
  }, [cleanup]);

  useEffect(() => cancel, [cancel]);
  return { recording, seconds, analyser, start, stop, cancel };
}

/**
 * Browser speech recognition, used when no Whisper server is available (e.g. Vercel-only hosting).
 * Chrome sends the audio to its own speech service; BhashaBuddy never stores it.
 */
export function useBrowserRecognition(onComplete: (text: string, error: MicError | null) => void) {
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const rec = useRef<{ r: Recognition; cancelled: boolean; text: string; error: MicError | null } | null>(null);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const start = useCallback((lang: Lang): MicError | null => {
    if (!SpeechRecognitionCtor) return "unsupported";
    const r = new SpeechRecognitionCtor();
    r.lang = LANGS.find((l) => l.code === lang)!.speech;
    r.interimResults = true;
    r.continuous = false;
    const state = { r, cancelled: false, text: "", error: null as MicError | null };
    r.onresult = (e) => {
      state.text = Array.from(e.results, (res) => res[0].transcript).join(" ").trim();
      setInterim(state.text);
    };
    r.onerror = (e) => {
      state.error = recognitionError(e.error) ?? state.error;
    };
    r.onend = () => {
      rec.current = null;
      setListening(false);
      setInterim("");
      if (!state.cancelled) onCompleteRef.current(state.text, state.error);
    };
    rec.current = state;
    try {
      r.start();
    } catch {
      rec.current = null;
      return "generic";
    }
    setListening(true);
    return null;
  }, []);

  const stop = useCallback(() => rec.current?.r.stop(), []);
  const cancel = useCallback(() => {
    if (!rec.current) return;
    rec.current.cancelled = true;
    rec.current.r.abort();
  }, []);
  useEffect(() => cancel, [cancel]);

  return { supported: !!SpeechRecognitionCtor, listening, interim, start, stop, cancel };
}

/** Browser SpeechSynthesis, picking a voice that matches the selected language. */
export function useSpeech() {
  const supported = typeof window !== "undefined" && "speechSynthesis" in window;
  const [speakingId, setSpeakingId] = useState<string | null>(null);

  useEffect(() => {
    if (!supported) return;
    // Chrome fills the voice list asynchronously; touching it early triggers the load.
    speechSynthesis.getVoices();
    const noop = () => {};
    speechSynthesis.addEventListener("voiceschanged", noop);
    return () => {
      speechSynthesis.removeEventListener("voiceschanged", noop);
      stopSpeaking();
    };
  }, [supported]);

  // Each speak() gets a number; stop() or a newer speak() makes it stale, so onDone knows it was cut off.
  const seq = useRef(0);
  const stop = useCallback(() => {
    seq.current++;
    stopSpeaking();
    setSpeakingId(null);
  }, [supported]);

  /** `onDone(true)` only when the text was heard to the end: not stopped, replaced or failed. */
  const speak = useCallback(
    (id: string, text: string, lang: Lang, onDone?: (finished: boolean) => void): SpeakResult => {
      const mine = ++seq.current;
      const result = startSpeaking(text, lang, (spoken) => {
        setSpeakingId((cur) => (cur === id ? null : cur));
        onDone?.(spoken && seq.current === mine);
      });
      if (result === "ok") setSpeakingId(id);
      return result;
    },
    [],
  );

  return { supported, speakingId, speak, stop };
}
