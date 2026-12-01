import test from 'node:test';
import assert from 'node:assert/strict';
import { callAIProvider, collectApiKeys, parseAgentResponse } from '../shared/ai-client.js';
import { PROVIDERS } from '../shared/constants.js';

test('parseAgentResponse parses raw JSON, fenced JSON, and plain prose fallback', () => {
  const fenced = '```json\n{"thought":"ok","message":"Done","proposed_actions":[{"type":"scroll","direction":"down"}],"done":false}\n```';
  const parsed = parseAgentResponse(fenced);
  assert.equal(parsed.message, 'Done');
  assert.equal(parsed.proposed_actions.length, 1);
  assert.equal(parsed.done, false);

  const plain = parseAgentResponse('Here is a plain text explanation.');
  assert.equal(plain.message, 'Here is a plain text explanation.');
  assert.deepEqual(plain.proposed_actions, []);
  assert.equal(plain.done, true);
});

test('callAIProvider enforces missing key error and calls Gemini/OpenAI/Anthropic cleanly', async () => {
  await assert.rejects(
    () =>
      callAIProvider({
        settings: { provider: PROVIDERS.GEMINI, apiKey: '' },
        systemPrompt: 'sys',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    /Missing API key/
  );

  const geminiMockFetch = async (url) => {
    assert.match(url, /generativelanguage\.googleapis\.com/);
    return {
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    thought: 'User wants summary',
                    message: 'Summary ready.',
                    proposed_actions: [],
                    done: true,
                  }),
                },
              ],
            },
          },
        ],
      }),
    };
  };

  const gemRes = await callAIProvider({
    settings: { provider: PROVIDERS.GEMINI, apiKey: 'test-key', model: 'gemini-2.5-flash' },
    systemPrompt: 'sys',
    messages: [{ role: 'user', content: 'summarize' }],
    fetchImpl: geminiMockFetch,
  });
  assert.equal(gemRes.message, 'Summary ready.');
  assert.equal(gemRes.provider, PROVIDERS.GEMINI);

  const openAiMockFetch = async (url, init) => {
    assert.match(url, /api\.openai\.com\/v1\/chat\/completions/);
    assert.match(init.headers.Authorization, /Bearer sk-test/);
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                thought: 'Click button',
                message: 'Ready to click.',
                proposed_actions: [{ type: 'click', targetId: 'e1' }],
                done: false,
              }),
            },
          },
        ],
      }),
    };
  };

  const oaiRes = await callAIProvider({
    settings: { provider: PROVIDERS.OPENAI, apiKey: 'sk-test', model: 'gpt-4o-mini' },
    systemPrompt: 'sys',
    messages: [{ role: 'user', content: 'click next' }],
    fetchImpl: openAiMockFetch,
  });
  assert.equal(oaiRes.proposed_actions[0].targetId, 'e1');
  assert.equal(oaiRes.done, false);
});

test('callAIProvider fails over across up to 3 API keys on rate-limit/auth errors', async () => {
  const keys = collectApiKeys({ apiKeys: ['key-1', 'key-2', 'key-3', 'key-4'] });
  assert.deepEqual(keys, ['key-1', 'key-2', 'key-3']);

  const seenUrls = [];
  const failoverFetch = async (url) => {
    seenUrls.push(url);
    if (seenUrls.length === 1) {
      return { ok: false, status: 429, text: async () => 'quota exceeded' };
    }
    if (seenUrls.length === 2) {
      return { ok: false, status: 401, text: async () => 'invalid key' };
    }
    return {
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [{ text: JSON.stringify({ thought: 'ok', message: 'Key 3 succeeded', proposed_actions: [], done: true }) }],
            },
          },
        ],
      }),
    };
  };

  const res = await callAIProvider({
    settings: {
      provider: PROVIDERS.GEMINI,
      apiKeys: ['gem-1', 'gem-2', 'gem-3'],
      model: 'gemini-2.5-flash',
    },
    systemPrompt: 'sys',
    messages: [{ role: 'user', content: 'hello' }],
    fetchImpl: failoverFetch,
  });

  assert.equal(seenUrls.length, 3);
  assert.match(seenUrls[0], /key=gem-1/);
  assert.match(seenUrls[1], /key=gem-2/);
  assert.match(seenUrls[2], /key=gem-3/);
  assert.equal(res.keyIndexUsed, 3);
  assert.equal(res.message, 'Key 3 succeeded');
});

test('callAIProvider routes PROVIDERS.GROQ to api.groq.com with json_object', async () => {
  let capturedUrl = '';
  let capturedBody = null;
  const groqMockFetch = async (url, init) => {
    capturedUrl = url;
    capturedBody = JSON.parse(init.body);
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                thought: 'Groq fast inference',
                message: 'Groq summary ready.',
                proposed_actions: [],
                done: true,
              }),
            },
          },
        ],
      }),
    };
  };

  const res = await callAIProvider({
    settings: {
      provider: PROVIDERS.GROQ,
      apiKeys: ['gsk_mock_1', 'gsk_mock_2'],
    },
    systemPrompt: 'sys',
    messages: [{ role: 'user', content: 'summarize' }],
    fetchImpl: groqMockFetch,
  });

  assert.equal(capturedUrl, 'https://api.groq.com/openai/v1/chat/completions');
  assert.equal(capturedBody.model, 'openai/gpt-oss-120b');
  assert.deepEqual(capturedBody.response_format, { type: 'json_object' });
  assert.equal(res.provider, PROVIDERS.GROQ);
  assert.equal(res.message, 'Groq summary ready.');
});

test('callAIProvider auto-discovers an active model on 404 model_not_found', async () => {
  const calls = [];
  const autoDiscoverFetch = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith('/chat/completions') && calls.length === 1) {
      return {
        ok: false,
        status: 404,
        text: async () => '{"error":{"code":"model_not_found"}}',
      };
    }
    if (url.endsWith('/models')) {
      return {
        ok: true,
        json: async () => ({
          data: [
            { id: 'whisper-large-v3' },
            { id: 'openai/gpt-oss-20b' },
          ],
        }),
      };
    }
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                thought: 'Recovered',
                message: 'Auto-discovered model worked.',
                proposed_actions: [],
                done: true,
              }),
            },
          },
        ],
      }),
    };
  };

  const res = await callAIProvider({
    settings: {
      provider: PROVIDERS.GROQ,
      model: 'retired-model-name',
      apiKeys: ['gsk_mock_1'],
    },
    systemPrompt: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: autoDiscoverFetch,
  });

  assert.equal(calls.length, 3);
  assert.equal(calls[1].url, 'https://api.groq.com/openai/v1/models');
  assert.equal(calls[2].body.model, 'openai/gpt-oss-20b');
  assert.equal(res.message, 'Auto-discovered model worked.');
});

test('callAIProvider falls back to lighter model on 429 TPM rate limit', async () => {
  const modelsTried = [];
  const tpmFetch = async (url, init) => {
    if (url.endsWith('/models')) {
      return {
        ok: true,
        json: async () => ({
          data: [{ id: 'openai/gpt-oss-120b' }, { id: 'openai/gpt-oss-20b' }],
        }),
      };
    }
    const body = JSON.parse(init.body);
    modelsTried.push(body.model);
    if (body.model === 'openai/gpt-oss-120b') {
      return { ok: false, status: 429, text: async () => 'TPM limit reached' };
    }
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                thought: 'Used lighter model',
                message: 'Answered with 20b after 429.',
                proposed_actions: [],
                done: true,
              }),
            },
          },
        ],
      }),
    };
  };

  const res = await callAIProvider({
    settings: {
      provider: PROVIDERS.GROQ,
      model: 'openai/gpt-oss-120b',
      apiKeys: ['gsk_1', 'gsk_2'],
    },
    systemPrompt: 'sys',
    messages: [{ role: 'user', content: 'hi' }],
    fetchImpl: tpmFetch,
  });

  assert.deepEqual(modelsTried, ['openai/gpt-oss-120b', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b']);
  assert.equal(res.message, 'Answered with 20b after 429.');
});
