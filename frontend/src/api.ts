import type { Lang } from "./i18n";

// Production must set VITE_API_BASE_URL; localhost is only a dev fallback.
export const BASE = (import.meta.env.VITE_API_BASE_URL ?? (import.meta.env.DEV ? "http://localhost:8000" : "")).replace(/\/$/, "");

export type SttStatus = "ready" | "loading" | "disabled" | "error";

export interface ChatResponse {
  answer: string;
  intent: string;
  language: Lang;
  scheme: { id: string; name: string; category: string; official_source: string | null; verification_status: string; last_verified?: string | null; state_portals?: { label: string; links: { state: string; url: string }[] } | null } | null;
  verification_status: string | null;
  follow_up: string | null;
  /** The question to send when the user answers "yes" to follow_up. */
  follow_up_query: string | null;
  /** Set with intent "did_you_mean": the service we think was meant. We ask, we never answer for it. */
  suggested_scheme?: string;
  understood_by?: "nemotron"; // the rules missed it; the open model picked the service (facts still from our data)
  schemes?: string[];
  scheme_names?: string[]; // same order as schemes // "ration card and scholarship": every service answered, in order
  check_in_finder?: boolean; // "can I get X?": open the finder, which asks age and the rest
  suggestions: string[];
  disclaimer: string;
}

export interface SchemeDetail {
  id: string;
  name: string;
  description: string;
  required_documents: string[];
  application_steps: string[];
  official_source: string | null;
}

/** Answers for the eligibility finder. null = the user said "I don't know"; it never excludes a scheme. */
export interface Profile {
  age: number | null;
  gender: "female" | "male" | "other" | null;
  occupation: "student" | "farmer" | "worker" | "homemaker" | "other" | null;
  low_income: boolean | null;
  pregnant: boolean | null;
}

export interface EligibilityMatch {
  scheme_id: string;
  name: string;
  status: "likely" | "maybe";
  reasons: string[];
  to_confirm: (keyof Profile)[];
  related: { scheme_id: string; name: string }[];
  official_source: string | null;
  last_verified: string | null;
}

export interface EligibilityResult {
  matches: EligibilityMatch[];
  message: string;
  disclaimer: string;
}

/** One person (scheme_ids) or a whole family (members). Labels like "Amma" are shown on the plan, never stored. */
export type PlanRequest = { scheme_ids: string[]; members?: undefined } | { members: { label: string; scheme_ids: string[] }[]; scheme_ids?: undefined };

export interface VisitPlanData {
  steps: { scheme_id: string; name: string; who?: string | null; kind: "first" | "apply"; needed_for: string[]; where: string }[];
  documents: { text: string; for: string[] }[];
}

export interface Analytics {
  days: { day: string; chats: number; people: number }[];
  people: number;
  chats: number;
  voice: number;
  finder: number;
  languages: Record<string, number>;
  intents: Record<string, number>;
  services: Record<string, number>;
  top_questions: { service: string; intent: string; n: number }[];
  feedback: { helpful: number; not_helpful: number };
  not_covered: number;
  storage: "file" | "temporary" | "redis";
  resettable?: boolean; // laptop runs only (SQLite or Redis on localhost)
}

export interface Stats {
  schemes: number;
  schemes_with_rules: number;
  languages: string[];
  question_types: string[];
  safety_checks: string[];
  accuracy: { correct: number; total: number; confident_mistakes: number; by_language: Record<string, { correct: number; total: number }> };
  read_aloud_server: boolean;
  speech_to_text: SttStatus;
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

// A random id per visit so analytics can count people. Not linked to a name, phone or device; a new tab is a new visit.
const newId = () => (crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9-]/g, "");
let session = (() => { try { return sessionStorage.getItem("bb-session") || newId(); } catch { return newId(); } })();
/** Helper mode: the next citizen is a new person. */
export function newSession() {
  session = newId();
  try { sessionStorage.setItem("bb-session", session); } catch { /* counted per page load instead */ }
}
try { sessionStorage.setItem("bb-session", session); } catch { /* not kept across reloads */ }
const counted = () => ({ "Content-Type": "application/json", "X-Session": session });

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 70_000): Promise<T> {
  let res: Response;
  try {
    // Long timeout: a free backend host can take ~50s to wake from a cold start.
    res = await fetch(BASE + path, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new ApiError("offline", 0);
  }
  const body = await res.json().catch(() => null);
  // A non-JSON reply (e.g. the host's HTML 404 page) means we are not talking to our API at all.
  if (body === null) throw new ApiError("offline", 0);
  if (!res.ok) {
    // Forms routes send {code, message, retryable}; the code ("no_form", "not_configured") picks what the user sees.
    const detail = typeof body?.detail === "string" ? body.detail : typeof body?.detail?.code === "string" ? body.detail.code : "";
    throw new ApiError(detail, res.status);
  }
  return body as T;
}

import type { FormField } from "./forms";

export type FoundForm = { scheme_id: string; state: string | null; url: string; title: string; source: "saved" | "search"; older?: boolean };
export type ReadForm = { url: string; title: string; pages: { width: number; height: number }[]; fields: FormField[] };

export const api = {
  findForm: (schemeId: string, state: string) =>
    request<FoundForm>(`/api/forms/find?scheme_id=${encodeURIComponent(schemeId)}${state ? `&state=${encodeURIComponent(state)}` : ""}`, {}, 120_000),
  readForm: (url: string, language: Lang) => request<ReadForm>(`/api/forms/read?language=${language}&url=${encodeURIComponent(url)}`, {}, 180_000),
  /** Values read from an uploaded document. The file goes to the server only to be read; it is not saved. */
  extract: (file: File, fields: { key: string; label: string; kind: string; choices?: { value: string; label: string }[] }[]) => {
    const body = new FormData();
    body.append("file", file);
    body.append("fields", JSON.stringify(fields));
    return request<{ values: Record<string, string> }>("/api/forms/extract", { method: "POST", body }, 120_000);
  },
  /** Which kind of certificate a photo is, read on the server with local OCR; only the type comes back. */
  certificateType: (file: File) => {
    const body = new FormData();
    body.append("file", file);
    return request<{ type: string | null }>("/api/certificate/type", { method: "POST", body }, 60_000);
  },
  formStates: (schemeId: string) => request<string[]>(`/api/forms/states?scheme_id=${encodeURIComponent(schemeId)}`),
  formPage: (url: string, page: number) => `${BASE}/api/forms/page?url=${encodeURIComponent(url)}&page=${page}`,
  health: () => request<{ status: string; speech_to_text: SttStatus }>("/health", {}, 15_000),
  schemeNames: async (language: Lang) => {
    const list = await request<{ id: string; name: string }[]>(`/api/schemes?language=${language}`);
    if (!Array.isArray(list)) throw new ApiError("", 500);
    return Object.fromEntries(list.map((s) => [s.id, s.name])) as Record<string, string>;
  },
  scheme: async (id: string, language: Lang) => {
    const s = await request<SchemeDetail>(`/api/schemes/${encodeURIComponent(id)}?language=${language}`);
    if (typeof s?.name !== "string" || !Array.isArray(s.required_documents)) throw new ApiError("", 500);
    return s;
  },
  /** `voice`: asked by voice. `replay`: the same question re-asked in another language, not counted again. */
  chat: (message: string, language: Lang, lastSchemeId?: string, opts: { voice?: boolean; replay?: boolean } = {}) =>
    request<ChatResponse>("/api/chat", {
      method: "POST",
      headers: counted(),
      body: JSON.stringify({ message, language, context: { last_scheme_id: lastSchemeId ?? null }, ...opts }),
    }),
  analytics: async () => {
    const a = await request<Analytics>("/api/analytics");
    if (!Array.isArray(a?.days) || typeof a.languages !== "object") throw new ApiError("", 500);
    return a;
  },
  resetAnalytics: () => request<Analytics>("/api/analytics/reset", { method: "POST" }),
  stats: () => request<Stats>("/api/stats", {}, 20_000),
  plan: async (body: PlanRequest, language: Lang) => {
    const p = await request<VisitPlanData>("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...body, language }),
    });
    if (!Array.isArray(p?.steps) || !Array.isArray(p.documents)) throw new ApiError("", 500);
    return p;
  },
  eligibility: async (profile: Partial<Profile>, language: Lang, focus?: string) => {
    const r = await request<EligibilityResult>("/api/eligibility", {
      method: "POST",
      headers: counted(),
      body: JSON.stringify({ ...profile, language, focus }),
    });
    if (!Array.isArray(r?.matches) || typeof r.message !== "string") throw new ApiError("", 500);
    return r;
  },
  transcribe: (audio: Blob, language: Lang) => {
    const form = new FormData();
    form.append("audio", audio, "recording." + (audio.type.includes("mp4") ? "mp4" : audio.type.includes("ogg") ? "ogg" : "webm"));
    form.append("language", language);
    return request<{ transcript: string; detected_language: string | null; status: string }>("/api/transcribe", { method: "POST", body: form }, 120_000);
  },
  feedback: (helpful: boolean, intent?: string, schemeId?: string) =>
    request("/api/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ helpful, intent, scheme_id: schemeId }),
    }).catch(() => undefined), // feedback is best-effort
};
