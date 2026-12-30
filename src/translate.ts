import { canonicalUrl } from "./normalize";
import type { SecurityEvent } from "./types";

export interface TranslationProvider {
  cacheKey: string;
  translate(text: string): Promise<string>;
}

export interface TranslationCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface TranslationResult {
  events: SecurityEvent[];
  stats: {
    translated: number;
    untranslated: number;
    failed: number;
    cacheErrors: number;
  };
}

interface CachedTranslation {
  title: string;
  firstSummarySentence: string;
}

function splitFirstSentence(text: string): { first: string; rest: string } {
  const match = /[。！？]|[.!?](?=\s|$)/u.exec(text);
  if (!match || match.index === undefined) return { first: text, rest: "" };
  const end = match.index + match[0].length;
  return { first: text.slice(0, end).trim(), rest: text.slice(end).trimStart() };
}

async function cacheKey(providerKey: string, event: SecurityEvent): Promise<string> {
  const input = `${providerKey}\0${canonicalUrl(event.url)}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const hex = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return `cache/translations/v1/${hex}.json`;
}

function isCachedTranslation(value: unknown): value is CachedTranslation {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.title === "string" &&
    record.title.trim().length > 0 &&
    typeof record.firstSummarySentence === "string"
  );
}

function applyTranslation(
  event: SecurityEvent,
  translated: CachedTranslation,
): SecurityEvent {
  const originalTitle = event.originalTitle ?? event.title;
  const originalSummary = event.originalSummary ?? event.summary;
  const { rest } = splitFirstSentence(originalSummary);
  return {
    ...event,
    title: translated.title.trim(),
    summary: [translated.firstSummarySentence.trim(), rest].filter(Boolean).join(" "),
    originalTitle,
    originalSummary,
    translationStatus: "translated",
  };
}

export async function translateEvents(
  events: SecurityEvent[],
  options: {
    provider?: TranslationProvider;
    cache?: TranslationCache;
    configurationError?: boolean;
  } = {},
): Promise<TranslationResult> {
  const stats = { translated: 0, untranslated: 0, failed: 0, cacheErrors: 0 };
  const localCache = new Map<string, CachedTranslation>();
  const result: SecurityEvent[] = [];

  for (const event of events) {
    if (event.region !== "foreign") {
      result.push(event);
      continue;
    }

    const originalTitle = event.originalTitle ?? event.title;
    const originalSummary = event.originalSummary ?? event.summary;
    const provider = options.provider;

    if (!provider) {
      const status = options.configurationError ? "failed" : "untranslated";
      stats[status]++;
      result.push({ ...event, translationStatus: status });
      continue;
    }

    const key = await cacheKey(provider.cacheKey, {
      ...event,
      originalTitle,
      originalSummary,
    });
    let translated = localCache.get(key);
    if (!translated && options.cache) {
      try {
        const cached = await options.cache.get(key);
        if (cached) {
          const parsed: unknown = JSON.parse(cached);
          if (isCachedTranslation(parsed)) translated = parsed;
          else stats.cacheErrors++;
        }
      } catch {
        stats.cacheErrors++;
      }
    }

    if (!translated) {
      try {
        const { first } = splitFirstSentence(originalSummary);
        translated = {
          title: await provider.translate(originalTitle),
          firstSummarySentence: first ? await provider.translate(first) : "",
        };
        if (!translated.title.trim() || (first && !translated.firstSummarySentence.trim())) {
          throw new Error("Translation provider returned empty text");
        }
        localCache.set(key, translated);
        if (options.cache) {
          try {
            await options.cache.put(key, JSON.stringify(translated));
          } catch {
            stats.cacheErrors++;
          }
        }
      } catch {
        stats.failed++;
        result.push({ ...event, translationStatus: "failed" });
        continue;
      }
    } else {
      localCache.set(key, translated);
    }

    stats.translated++;
    result.push(applyTranslation(event, translated));
  }

  return { events: result, stats };
}

export function createHttpTranslationProvider(
  endpoint: string,
  apiKey: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): TranslationProvider {
  const url = new URL(endpoint);
  if (url.protocol !== "https:") {
    throw new Error("Translation API endpoint must use HTTPS");
  }
  if (!apiKey.trim() || !model.trim()) {
    throw new Error("Translation API key and model are required");
  }

  return {
    cacheKey: `${url.origin}${url.pathname}:${model}`,
    async translate(text: string): Promise<string> {
      const response = await fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          messages: [
            {
              role: "system",
              content:
                "Translate the supplied cybersecurity text into Simplified Chinese. Preserve CVE identifiers, product names, URLs, and technical meaning. Return only the translation.",
            },
            { role: "user", content: text },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Translation API returned HTTP ${response.status}`);

      const data: unknown = await response.json();
      if (typeof data !== "object" || data === null) {
        throw new Error("Translation API returned an invalid response");
      }
      const choices = (data as { choices?: unknown }).choices;
      const firstChoice = Array.isArray(choices) ? choices[0] : undefined;
      const message =
        typeof firstChoice === "object" && firstChoice !== null
          ? (firstChoice as { message?: { content?: unknown } }).message
          : undefined;
      if (typeof message?.content !== "string" || !message.content.trim()) {
        throw new Error("Translation API response is missing translated text");
      }
      return message.content.trim();
    },
  };
}
