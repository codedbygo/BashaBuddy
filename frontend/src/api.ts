import type { Lang } from "./i18n";

// Production must set VITE_API_BASE_URL; localhost is only a dev fallback.
export const BASE = (import.meta.env.VITE_API_BASE_URL ?? (import.meta.env.DEV ? "http://localhost:8000" : "")).replace(/\/$/, "");

export type SttStatus = "ready" | "loading" | "disabled" | "error";

export interface ChatResponse {
  answer: string;
  intent: string;
  language: Lang;
  scheme: { id: string; name: string; category: string; official_source: string | null; verification_status: string; last_verified?: string | null } | null;
  verification_status: string | null;
  follow_up: string | null;
  /** The question to send when the user answers "yes" to follow_up. */
  follow_up_query: string | null;
  /** Set with intent "did_you_mean": the service we think was meant. We ask, we never answer for it. */
  suggested_scheme?: string;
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

export interface VisitPlanData {
  steps: { scheme_id: string; name: string; kind: "first" | "apply"; needed_for: string[]; where: string }[];
  documents: { text: string; for: string[] }[];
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
    const detail = typeof body?.detail === "string" ? body.detail : "";
    throw new ApiError(detail, res.status);
  }
  return body as T;
}

export const api = {
  health: () => request<{ status: string; speech_to_text: SttStatus }>("/health", {}, 15_000),
  scheme: async (id: string, language: Lang) => {
    const s = await request<SchemeDetail>(`/api/schemes/${encodeURIComponent(id)}?language=${language}`);
    if (typeof s?.name !== "string" || !Array.isArray(s.required_documents)) throw new ApiError("", 500);
    return s;
  },
  chat: (message: string, language: Lang, lastSchemeId?: string) =>
    request<ChatResponse>("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, language, context: { last_scheme_id: lastSchemeId ?? null } }),
    }),
  stats: () => request<Stats>("/api/stats", {}, 20_000),
  plan: async (schemeIds: string[], language: Lang) => {
    const p = await request<VisitPlanData>("/api/plan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scheme_ids: schemeIds, language }),
    });
    if (!Array.isArray(p?.steps) || !Array.isArray(p.documents)) throw new ApiError("", 500);
    return p;
  },
  eligibility: async (profile: Partial<Profile>, language: Lang) => {
    const r = await request<EligibilityResult>("/api/eligibility", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...profile, language }),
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
