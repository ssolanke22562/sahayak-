/**
 * Multi-provider AI client for Sahayak with 3-API-key automatic failover.
 * Supports Gemini, OpenAI / Compatible, Anthropic Claude, Ollama, and Local Offline Mode.
 */

import { PROVIDERS, PROVIDER_DEFAULTS } from './constants.js';
import { runOfflineAssistant } from './offline-fallback.js';

/**
 * Extracts and normalizes a structured agent JSON payload from raw model text.
 * Falls back gracefully to a plain conversational response if JSON parsing fails.
 * @param {string} rawText
 * @returns {{ thought: string, message: string, proposed_actions: Array<object>, done: boolean }}
 */
export function parseAgentResponse(rawText) {
  const text = String(rawText || '').trim();
  if (!text) {
    return {
      thought: '',
      message: 'The model returned an empty response.',
      proposed_actions: [],
      done: true,
    };
  }

  const candidates = [text];
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    candidates.unshift(fenceMatch[1].trim());
  }

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    candidates.push(text.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const actions = Array.isArray(parsed.proposed_actions) ? parsed.proposed_actions : [];
        return {
          thought: typeof parsed.thought === 'string' ? parsed.thought : '',
          message: typeof parsed.message === 'string' ? parsed.message : JSON.stringify(parsed),
          proposed_actions: actions,
          done: typeof parsed.done === 'boolean' ? parsed.done : actions.length === 0,
        };
      }
    } catch {
      // Try next candidate
    }
  }

  return {
    thought: '',
    message: text,
    proposed_actions: [],
    done: true,
  };
}

/**
 * Collects up to 3 non-empty unique API keys from settings.
 * @param {object} settings
 * @returns {string[]}
 */
export function collectApiKeys(settings) {
  const rawList = [];
  if (Array.isArray(settings?.apiKeys)) {
    rawList.push(...settings.apiKeys);
  }
  if (settings?.apiKey) {
    rawList.push(settings.apiKey);
  }
  const seen = new Set();
  const keys = [];
  for (const k of rawList) {
    const trimmed = String(k || '').trim();
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed);
      keys.push(trimmed);
    }
    if (keys.length >= 3) break;
  }
  return keys;
}

/**
 * Infers an override provider profile when failing over to a key with a distinct provider prefix.
 */
function resolveConfigForKey(settings, apiKey, isFailover) {
  let provider = settings?.provider || PROVIDERS.OFFLINE;
  let defaults = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS[PROVIDERS.OFFLINE];
  let model = (settings?.model || defaults.model).trim();
  let baseUrl = (settings?.baseUrl || defaults.baseUrl).replace(/\/+$/, '');

  if (isFailover && apiKey) {
    if (apiKey.startsWith('AIza') && provider !== PROVIDERS.GEMINI) {
      provider = PROVIDERS.GEMINI;
      defaults = PROVIDER_DEFAULTS[PROVIDERS.GEMINI];
      model = defaults.model;
      baseUrl = defaults.baseUrl;
    } else if (apiKey.startsWith('sk-ant-') && provider !== PROVIDERS.ANTHROPIC) {
      provider = PROVIDERS.ANTHROPIC;
      defaults = PROVIDER_DEFAULTS[PROVIDERS.ANTHROPIC];
      model = defaults.model;
      baseUrl = defaults.baseUrl;
    } else if (apiKey.startsWith('gsk_') && provider !== PROVIDERS.GROQ) {
      provider = PROVIDERS.GROQ;
      defaults = PROVIDER_DEFAULTS[PROVIDERS.GROQ];
      model = defaults.model;
      baseUrl = defaults.baseUrl;
    } else if (apiKey.startsWith('sk-or-')) {
      provider = PROVIDERS.OPENAI;
      model = 'openai/gpt-4o-mini';
      baseUrl = 'https://openrouter.ai/api/v1';
    } else if (apiKey.startsWith('sk-') && provider !== PROVIDERS.OPENAI) {
      provider = PROVIDERS.OPENAI;
      defaults = PROVIDER_DEFAULTS[PROVIDERS.OPENAI];
      model = defaults.model;
      baseUrl = defaults.baseUrl;
    }
  }

  return {
    provider,
    apiKey,
    model,
    baseUrl,
    requiresKey: defaults.requiresKey,
  };
}

class ProviderHttpError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function isRetryableStatus(status) {
  return [401, 403, 429, 500, 502, 503, 504].includes(status);
}

async function callGemini({ config, systemPrompt, messages, fetchImpl }) {
  const url = `${config.baseUrl}/models/${encodeURIComponent(config.model)}:generateContent?key=${encodeURIComponent(config.apiKey)}`;

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!response.ok) {
    const errBody = await response.text();
    throw new ProviderHttpError(`Gemini API error (${response.status}): ${errBody.slice(0, 260)}`, response.status);
  }

  const data = await response.json();
  const rawText =
    data?.candidates?.[0]?.content?.parts
      ?.map((p) => p.text || '')
      .join('') || '';
  return {
    rawText,
    usage: data?.usageMetadata || null,
  };
}

async function discoverFallbackOpenAIModels(baseUrl, headers, currentModel, fetchImpl, preferLighter = false) {
  try {
    const res = await fetchImpl(`${baseUrl}/models`, { method: 'GET', headers });
    if (!res.ok) return [];
    const data = await res.json();
    const ids = (data?.data || [])
      .map((m) => m?.id)
      .filter((id) => typeof id === 'string' && id !== currentModel);

    const chatModels = ids.filter(
      (id) => !/(whisper|tts|orpheus|guard|safeguard|embed|moderation|audio)/i.test(id)
    );
    if (chatModels.length === 0) return [];

    const preferredPatterns = preferLighter
      ? [
          /gpt-oss-20b/i,
          /llama-3\.1-8b|8b-instant/i,
          /qwen/i,
          /minimax/i,
          /muse/i,
          /gpt-4o-mini/i,
          /llama/i,
        ]
      : [
          /gpt-oss-120b/i,
          /gpt-oss-20b/i,
          /qwen/i,
          /llama-3\.3|llama-3\.1|llama/i,
          /gpt-4o/i,
          /deepseek/i,
        ];

    const ordered = [];
    for (const pat of preferredPatterns) {
      for (const id of chatModels) {
        if (pat.test(id) && !ordered.includes(id)) {
          ordered.push(id);
        }
      }
    }
    for (const id of chatModels) {
      if (!ordered.includes(id)) ordered.push(id);
    }
    return ordered.slice(0, 4);
  } catch {
    return [];
  }
}

async function discoverFallbackOpenAIModel(baseUrl, headers, currentModel, fetchImpl, preferLighter = false) {
  const models = await discoverFallbackOpenAIModels(baseUrl, headers, currentModel, fetchImpl, preferLighter);
  return models[0] || null;
}

async function callOpenAICompatible({ config, systemPrompt, messages, fetchImpl }) {
  const url = `${config.baseUrl}/chat/completions`;
  const headers = { 'Content-Type': 'application/json' };
  if (config.apiKey) {
    headers.Authorization = `Bearer ${config.apiKey}`;
  }

  const payload = {
    model: config.model,
    temperature: 0.2,
    messages: [{ role: 'system', content: systemPrompt }, ...messages],
  };

  if (
    config.provider === PROVIDERS.GROQ ||
    (config.provider === PROVIDERS.OPENAI && config.baseUrl.includes('api.openai.com'))
  ) {
    payload.response_format = { type: 'json_object' };
  }

  let response = await fetchImpl(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });

  if (!response.ok && response.status === 404) {
    const errText = await response.text();
    const fallbackModel = await discoverFallbackOpenAIModel(config.baseUrl, headers, payload.model, fetchImpl);
    if (fallbackModel) {
      payload.model = fallbackModel;
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
    } else {
      throw new ProviderHttpError(`${config.provider} API error (404): ${errText.slice(0, 260)}`, 404);
    }
  }

  if (!response.ok && response.status === 400 && payload.response_format) {
    const errText = await response.text();
    if (/response_format|json_object/i.test(errText)) {
      delete payload.response_format;
      response = await fetchImpl(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
    } else {
      throw new ProviderHttpError(`${config.provider} API error (400): ${errText.slice(0, 260)}`, 400);
    }
  }

  if (!response.ok) {
    const errBody = await response.text();
    throw new ProviderHttpError(`${config.provider} API error (${response.status}): ${errBody.slice(0, 260)}`, response.status);
  }

  const data = await response.json();
  const rawText = data?.choices?.[0]?.message?.content || '';
  return {
    rawText,
    usage: data?.usage || null,
  };
}

async function callAnthropic({ config, systemPrompt, messages, fetchImpl }) {
  const url = `${config.baseUrl}/messages`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: config.model,
      max_tokens: 1800,
      temperature: 0.2,
      system: systemPrompt,
      messages: messages.map((m) => ({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: m.content,
      })),
    }),
  });

  if (!response.ok) {
    const errBody = await response.text();
    throw new ProviderHttpError(`Anthropic API error (${response.status}): ${errBody.slice(0, 260)}`, response.status);
  }

  const data = await response.json();
  const rawText = Array.isArray(data?.content)
    ? data.content.map((c) => c.text || '').join('')
    : '';
  return {
    rawText,
    usage: data?.usage || null,
  };
}

async function invokeSingleConfig({ config, systemPrompt, messages, fetchImpl }) {
  if (config.provider === PROVIDERS.GEMINI) {
    return await callGemini({ config, systemPrompt, messages, fetchImpl });
  }
  if (config.provider === PROVIDERS.ANTHROPIC) {
    return await callAnthropic({ config, systemPrompt, messages, fetchImpl });
  }
  return await callOpenAICompatible({ config, systemPrompt, messages, fetchImpl });
}

/**
 * Invokes the configured AI provider (failing over across up to 3 API keys if needed)
 * and returns a parsed structured agent turn.
 * @param {object} params
 * @returns {Promise<object>}
 */
export async function callAIProvider({
  settings,
  systemPrompt,
  messages,
  snapshot,
  userPrompt,
  fetchImpl = globalThis.fetch,
}) {
  const baseProvider = settings?.provider || PROVIDERS.OFFLINE;
  const defaults = PROVIDER_DEFAULTS[baseProvider] || PROVIDER_DEFAULTS[PROVIDERS.OFFLINE];

  if (baseProvider === PROVIDERS.OFFLINE) {
    const localResult = runOfflineAssistant(userPrompt, snapshot);
    return {
      ...localResult,
      provider: PROVIDERS.OFFLINE,
      keyIndexUsed: 0,
      usage: null,
    };
  }

  const keys = collectApiKeys(settings);
  if (defaults.requiresKey && keys.length === 0) {
    throw new Error(`Missing API key for ${baseProvider}. Open Settings to add up to 3 API keys or switch to Built-in Local Mode.`);
  }

  const attempts = keys.length > 0 ? keys : [''];
  let lastError = null;

  for (let i = 0; i < attempts.length; i++) {
    const config = resolveConfigForKey(settings, attempts[i], i > 0);
    try {
      const result = await invokeSingleConfig({ config, systemPrompt, messages, fetchImpl });
      const parsed = parseAgentResponse(result.rawText);
      return {
        ...parsed,
        provider: config.provider,
        keyIndexUsed: keys.length > 0 ? i + 1 : 0,
        usage: result.usage,
      };
    } catch (err) {
      lastError = err;
      const canRetryNext = i < attempts.length - 1 && (!err.status || isRetryableStatus(err.status));
      if (!canRetryNext) {
        // If rate-limited (429) on an OpenAI-compatible/Groq endpoint, try alternative active chat models
        if (err.status === 429 && config.provider !== PROVIDERS.GEMINI && config.provider !== PROVIDERS.ANTHROPIC) {
          const headers = { 'Content-Type': 'application/json' };
          if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
          const candidateModels = await discoverFallbackOpenAIModels(config.baseUrl, headers, config.model, fetchImpl, true);
          for (const altModel of candidateModels) {
            try {
              const lighterConfig = { ...config, model: altModel };
              const fallbackResult = await invokeSingleConfig({
                config: lighterConfig,
                systemPrompt,
                messages,
                fetchImpl,
              });
              const parsed = parseAgentResponse(fallbackResult.rawText);
              return {
                ...parsed,
                provider: lighterConfig.provider,
                keyIndexUsed: keys.length > 0 ? i + 1 : 0,
                usage: fallbackResult.usage,
              };
            } catch (altErr) {
              lastError = altErr;
              if (![429, 404, 400].includes(altErr.status)) {
                throw altErr;
              }
            }
          }
          const waitMatch = String(lastError?.message || err.message).match(/try again in ([\d.]+s)/i);
          const waitHint = waitMatch ? ` Please wait ~${waitMatch[1]} and retry.` : ' Please wait a few seconds and retry.';
          throw new ProviderHttpError(
            `${config.provider} rate limit reached across available models.${waitHint} (Tip: switch Context Scope to "Visible Viewport Only" in the eye menu to use fewer tokens.)`,
            429
          );
        }
        throw err;
      }
    }
  }

  throw lastError || new Error('All configured API keys failed.');
}
