// Imperative voice helpers shared by the chat, hands-free mode and the form helper.
import { api, BASE } from "./api";
import { LANGS, type Lang } from "./i18n";

export type MicError = "denied" | "missing" | "unsupported" | "generic";
export type SpeakResult = "ok" | "no-voice" | "unsupported";
export type VoiceMode = "whisper" | "browser" | "none";
export const MIME_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

// Minimal typing for the Web Speech API (not in TypeScript's DOM lib).
export interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export const SpeechRecognitionCtor: (new () => Recognition) | undefined =
  typeof window !== "undefined" ? ((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition) : undefined;

export function recognitionError(code: string): MicError | null {
  // "no-speech" and "aborted" just end with an empty transcript.
  if (code === "not-allowed" || code === "service-not-allowed") return "denied";
  if (code === "audio-capture") return "missing";
  if (code === "network") return "generic";
  return null;
}

export function getUserMediaError(e: unknown): MicError {
  const name = (e as DOMException).name;
  return name === "NotAllowedError" || name === "SecurityError" ? "denied" : name === "NotFoundError" ? "missing" : "generic";
}

const speechCode = (lang: Lang) => LANGS.find((l) => l.code === lang)!.speech;

let audio: { el: HTMLAudioElement; done: (spoken?: boolean) => void; ctrl: AbortController } | null = null;

/** Stop whatever is being read, by the browser voice or by the server audio. */
export function stopSpeaking() {
  if (typeof window !== "undefined" && "speechSynthesis" in window) speechSynthesis.cancel();
  if (audio) {
    const { el, done, ctrl } = audio;
    audio = null;
    ctrl.abort();
    el.pause();
    done(false);
  }
}

/**
 * Fallback when the device has no voice for the language (desktop Chrome has no Telugu):
 * the server turns the text into speech. Only the answer text is sent.
 */
function speakViaServer(text: string, lang: Lang, onDone: (spoken: boolean) => void) {
  const ctrl = new AbortController();
  const el = new Audio();
  let finished = false;
  const done = (spoken = false) => {
    if (finished) return;
    finished = true;
    if (audio?.el === el) audio = null;
    if (el.src) URL.revokeObjectURL(el.src);
    onDone(spoken);
  };
  audio = { el, done, ctrl };
  fetch(`${BASE}/api/tts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: text.slice(0, 2000), language: lang }),
    signal: ctrl.signal,
  })
    .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
    .then((blob) => {
      if (ctrl.signal.aborted) return;
      el.src = URL.createObjectURL(blob);
      el.onended = () => done(true);
      el.onerror = () => done(false);
      return el.play();
    })
    .catch(() => done(false));
}

/** Speak text with a voice matching the language. Calls onDone when finished, stopped or failed; `spoken` is true only when it played to the end. */
export function startSpeaking(text: string, lang: Lang, onDone: (spoken: boolean) => void): SpeakResult {
  if (typeof window === "undefined") return "unsupported";
  // Speak line by line: Chrome cuts off single utterances longer than ~15 seconds.
  const lines = text
    .split("\n")
    .filter((l) => !/https?:\/\//.test(l)) // "Official source: https://..." is for reading, not listening
    .filter((l) => !/^[―─—_\-\s]+$/.test(l)) // the divider between two schemes' answers is not read out
    .map((l) => l.replace(/^[•\-\s]+/, "").trim())
    .filter(Boolean);
  stopSpeaking();
  const voices = "speechSynthesis" in window ? speechSynthesis.getVoices() : [];
  const target = speechCode(lang).toLowerCase();
  const norm = (v: SpeechSynthesisVoice) => v.lang.replace("_", "-").toLowerCase();
  const voice = voices.find((v) => norm(v) === target) ?? voices.find((v) => norm(v).startsWith(lang));
  // Never read Telugu or Hindi text with an English voice (gibberish): use the server voice instead.
  if (!voice && (lang !== "en" || voices.length === 0)) {
    if (!lines.length) onDone(false);
    else speakViaServer(lines.join("\n"), lang, onDone);
    return "ok";
  }

  let finished = false;
  const finish = (spoken: boolean) => {
    if (!finished) {
      finished = true;
      onDone(spoken);
    }
  };
  if (!lines.length) {
    finish(false);
    return "ok";
  }
  lines.forEach((line, i) => {
    const u = new SpeechSynthesisUtterance(line);
    if (voice) u.voice = voice;
    u.lang = voice?.lang ?? target;
    u.rate = 0.95;
    if (i === lines.length - 1) u.onend = () => finish(true);
    u.onerror = () => finish(false);
    speechSynthesis.speak(u);
  });
  return "ok";
}

/** Chrome fills the voice list asynchronously; wait briefly for it on first use. */
function voicesReady(): Promise<void> {
  if (!("speechSynthesis" in window) || speechSynthesis.getVoices().length) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    speechSynthesis.addEventListener("voiceschanged", done, { once: true });
    setTimeout(done, 1500);
  });
}

/** Speak and resolve when finished (or immediately if no voice is available). */
export async function speakAsync(text: string, lang: Lang, signal?: AbortSignal): Promise<SpeakResult> {
  await voicesReady();
  if (signal?.aborted) return "ok";
  return new Promise((resolve) => {
    const result = startSpeaking(text, lang, () => resolve("ok"));
    if (result !== "ok") return resolve(result);
    signal?.addEventListener("abort", stopSpeaking, { once: true });
  });
}

export interface ListenResult {
  text: string;
  error?: MicError;
}

/** Listen for one utterance and return its text. Stops by itself after the speaker goes quiet. */
export function listenOnce(lang: Lang, mode: VoiceMode, signal: AbortSignal): Promise<ListenResult> {
  if (mode === "browser") return listenBrowser(lang, signal);
  if (mode === "whisper") return listenWhisper(lang, signal);
  return Promise.resolve({ text: "", error: "unsupported" });
}

function listenBrowser(lang: Lang, signal: AbortSignal): Promise<ListenResult> {
  if (!SpeechRecognitionCtor) return Promise.resolve({ text: "", error: "unsupported" });
  return new Promise((resolve) => {
    const r = new SpeechRecognitionCtor!();
    r.lang = speechCode(lang);
    r.interimResults = false;
    r.continuous = false;
    let text = "";
    let error: MicError | undefined;
    r.onresult = (e) => {
      text = Array.from(e.results, (res) => res[0].transcript).join(" ").trim();
    };
    r.onerror = (e) => {
      error = recognitionError(e.error) ?? undefined;
    };
    r.onend = () => resolve({ text, error });
    signal.addEventListener("abort", () => r.abort(), { once: true });
    try {
      r.start();
    } catch {
      resolve({ text: "", error: "generic" });
    }
  });
}

// Calibration knobs for the silence detector: tune if quiet speakers get cut off or noisy rooms never stop.
const SPEECH_RMS = 0.03; // loudness that counts as speech (0..1)
const END_SILENCE_MS = 1300; // stop this long after the speaker goes quiet
const NO_SPEECH_MS = 6000; // give up if nothing is said
const MAX_MS = 15000;

async function listenWhisper(lang: Lang, signal: AbortSignal): Promise<ListenResult> {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    return { text: "", error: "unsupported" };
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    return { text: "", error: getUserMediaError(e) };
  }
  const mimeType = MIME_TYPES.find((m) => MediaRecorder.isTypeSupported(m));
  const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const ctx = new AudioContext();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(analyser);
  const samples = new Uint8Array(analyser.fftSize);
  const chunks: Blob[] = [];

  const blob = await new Promise<Blob | null>((resolve) => {
    const startedAt = Date.now();
    let heardSpeech = false;
    let lastLoud = startedAt;
    const stop = () => {
      clearInterval(timer);
      if (recorder.state === "recording") recorder.stop();
    };
    const timer = window.setInterval(() => {
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const v of samples) sum += ((v - 128) / 128) ** 2;
      const now = Date.now();
      if (Math.sqrt(sum / samples.length) > SPEECH_RMS) {
        heardSpeech = true;
        lastLoud = now;
      }
      const quietAfterSpeech = heardSpeech && now - lastLoud > END_SILENCE_MS;
      if (quietAfterSpeech || (!heardSpeech && now - startedAt > NO_SPEECH_MS) || now - startedAt > MAX_MS) stop();
    }, 100);
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      ctx.close().catch(() => {});
      resolve(heardSpeech && !signal.aborted ? new Blob(chunks, { type: recorder.mimeType || "audio/webm" }) : null);
    };
    signal.addEventListener("abort", stop, { once: true });
    recorder.start();
  });
  if (!blob) return { text: "" };
  try {
    return { text: (await api.transcribe(blob, lang)).transcript };
  } catch {
    return { text: "", error: "generic" };
  }
}
