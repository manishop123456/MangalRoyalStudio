/**
 * Minimal Gemini REST client. The API key is read from the environment, sent only in the x-goog-api-key header and
 * never logged or returned. Errors are classified so the caller can show a calm message and count quota failures.
 */
export type GeminiFailureKind = 'quota' | 'unavailable' | 'blocked' | 'bad_request' | 'error';

export class GeminiError extends Error {
  constructor(
    public readonly kind: GeminiFailureKind,
    public readonly status: number,
    message: string
  ) {
    super(message);
  }
}

export interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}
export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}
export interface GeminiRequest {
  systemInstruction?: { parts: { text: string }[] };
  contents: GeminiContent[];
  generationConfig?: Record<string, unknown>;
}
export interface GeminiResult {
  text: string;
  images: { mimeType: string; data: string }[];
  /** Token counts reported by Gemini (usageMetadata), used for the spend estimate. */
  usage?: { inputTokens: number; outputTokens: number };
}

export type GeminiTransport = (model: string, body: GeminiRequest) => Promise<GeminiResult>;

export const geminiConfigured = (env: NodeJS.ProcessEnv = process.env): boolean => Boolean(env.GEMINI_API_KEY?.trim());
/**
 * Chat models, tried in order: the next one is used when a model is overloaded (503), retired for this key (404) or
 * out of quota (429). gemini-2.5-flash is retired for new API keys, so it is not in the default list.
 */
export const chatModels = (env: NodeJS.ProcessEnv = process.env): string[] => {
  const configured = (env.STYLIST_CHAT_MODELS || env.STYLIST_CHAT_MODEL || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  return configured.length ? configured : ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest'];
};
export const chatModel = (env: NodeJS.ProcessEnv = process.env): string => chatModels(env)[0]!;
export const imageModel = (env: NodeJS.ProcessEnv = process.env): string => env.STYLIST_IMAGE_MODEL?.trim() || 'gemini-3.1-flash-lite-image';

/** Real transport: one generateContent call. */
export const httpGemini: GeminiTransport = async (model, body) => {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new GeminiError('error', 0, 'GEMINI_API_KEY is not set');
  let res: Response;
  try {
    res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (e) {
    throw new GeminiError('unavailable', 0, e instanceof Error ? e.name : 'network error');
  }
  const raw = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(raw);
  } catch {
    /* keep null */
  }
  if (!res.ok) {
    const status: string = json?.error?.status ?? '';
    const msg: string = String(json?.error?.message ?? '').slice(0, 200);
    if (res.status === 429 || status === 'RESOURCE_EXHAUSTED') throw new GeminiError('quota', res.status, msg || 'quota exceeded');
    if (res.status === 503 || res.status === 500 || res.status === 504) throw new GeminiError('unavailable', res.status, msg);
    if (res.status === 400 || res.status === 404) throw new GeminiError('bad_request', res.status, msg);
    throw new GeminiError('error', res.status, msg);
  }
  const cand = json?.candidates?.[0];
  if (!cand || json?.promptFeedback?.blockReason || cand.finishReason === 'SAFETY' || cand.finishReason === 'PROHIBITED_CONTENT' || cand.finishReason === 'IMAGE_SAFETY') {
    throw new GeminiError('blocked', res.status, String(json?.promptFeedback?.blockReason ?? cand?.finishReason ?? 'no candidate'));
  }
  const parts: any[] = cand.content?.parts ?? [];
  const um = json?.usageMetadata;
  return {
    usage: um
      ? { inputTokens: Number(um.promptTokenCount) || 0, outputTokens: (Number(um.candidatesTokenCount) || 0) + (Number(um.thoughtsTokenCount) || 0) }
      : undefined,
    text: parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join(''),
    images: parts.filter((p) => p.inlineData?.data).map((p) => ({ mimeType: String(p.inlineData.mimeType || 'image/png'), data: String(p.inlineData.data) })),
  };
};
