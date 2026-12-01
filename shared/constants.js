/**
 * Shared constants, provider presets, and message identifiers for Sahayak.
 */

export const PROVIDERS = {
  OFFLINE: 'offline',
  GROQ: 'groq',
  GEMINI: 'gemini',
  OPENAI: 'openai',
  ANTHROPIC: 'anthropic',
  OLLAMA: 'ollama',
};

export const PROVIDER_DEFAULTS = {
  [PROVIDERS.OFFLINE]: {
    label: 'Built-in Local Mode (No API Key)',
    model: 'sahayak-local-v1',
    baseUrl: '',
    requiresKey: false,
  },
  [PROVIDERS.GROQ]: {
    label: 'Groq (Fast AI)',
    model: 'openai/gpt-oss-120b',
    baseUrl: 'https://api.groq.com/openai/v1',
    requiresKey: true,
  },
  [PROVIDERS.GEMINI]: {
    label: 'Google Gemini',
    model: 'gemini-2.5-flash',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    requiresKey: true,
  },
  [PROVIDERS.OPENAI]: {
    label: 'OpenAI / Compatible',
    model: 'gpt-4o-mini',
    baseUrl: 'https://api.openai.com/v1',
    requiresKey: true,
  },
  [PROVIDERS.ANTHROPIC]: {
    label: 'Anthropic Claude',
    model: 'claude-3-5-sonnet-latest',
    baseUrl: 'https://api.anthropic.com/v1',
    requiresKey: true,
  },
  [PROVIDERS.OLLAMA]: {
    label: 'Ollama (Local LLM)',
    model: 'llama3.2',
    baseUrl: 'http://localhost:11434/v1',
    requiresKey: false,
  },
};

export const APPROVAL_MODES = {
  STRICT: 'strict',
  AUTO_LOW_RISK: 'auto_low_risk',
};

export const CONTEXT_SCOPES = {
  VIEWPORT_AND_PAGE: 'viewport_and_page',
  VIEWPORT_ONLY: 'viewport_only',
  FULL_PAGE: 'full_page',
};

export const DEFAULT_SETTINGS = {
  provider: PROVIDERS.OFFLINE,
  apiKey: '',
  apiKeys: ['', '', ''], // Up to 3 API keys with automatic failover on rate-limit/errors
  model: PROVIDER_DEFAULTS[PROVIDERS.OFFLINE].model,
  baseUrl: '',
  approvalMode: APPROVAL_MODES.STRICT,
  contextScope: CONTEXT_SCOPES.VIEWPORT_AND_PAGE,
  maxSteps: 8,
  highlightOnHover: true,
  userProfile: '', // Optional personal details / instructions for smart form-fill & replies
};

export const ACTION_TYPES = [
  'click',
  'type',
  'select',
  'scroll',
  'navigate',
  'open_tab',
  'press_key',
  'wait',
  'highlight',
];

export const RISK_LEVELS = {
  LOW: 'low',
  MEDIUM: 'medium',
  HIGH: 'high',
};

export const MSG = {
  GET_ACTIVE_CONTEXT: 'SAHAYAK_GET_ACTIVE_CONTEXT',
  CAPTURE_DOM: 'SAHAYAK_CAPTURE_DOM',
  EXECUTE_ACTION: 'SAHAYAK_EXECUTE_ACTION',
  HIGHLIGHT_ELEMENT: 'SAHAYAK_HIGHLIGHT_ELEMENT',
  CLEAR_HIGHLIGHTS: 'SAHAYAK_CLEAR_HIGHLIGHTS',
  NAVIGATE_TAB: 'SAHAYAK_NAVIGATE_TAB',
  OPEN_TAB: 'SAHAYAK_OPEN_TAB',
  TAB_UPDATED_NOTICE: 'SAHAYAK_TAB_UPDATED_NOTICE',
};
