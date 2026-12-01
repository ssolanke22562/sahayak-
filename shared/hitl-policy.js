/**
 * Human-in-the-Loop (HITL) action validation, risk classification, and approval policy.
 */

import { ACTION_TYPES, APPROVAL_MODES, RISK_LEVELS } from './constants.js';

const HIGH_RISK_KEYWORDS = [
  'pay',
  'purchase',
  'buy',
  'checkout',
  'order',
  'place order',
  'submit',
  'delete',
  'remove',
  'erase',
  'destroy',
  'send',
  'publish',
  'post',
  'transfer',
  'wire',
  'confirm',
  'authorize',
  'grant',
  'revoke',
  'logout',
  'log out',
  'sign out',
  'unsubscribe',
  'deactivate',
  'close account',
];

const SENSITIVE_INPUT_KEYWORDS = [
  'password',
  'passcode',
  'pin',
  'cvv',
  'cvc',
  'card',
  'credit',
  'ssn',
  'social security',
  'bank',
  'routing',
  'account number',
  'otp',
  'token',
  'secret',
];

const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * Validates that an action object is structurally sound and safe to evaluate.
 * @param {object} action
 * @returns {{ valid: boolean, error?: string }}
 */
export function validateAction(action) {
  if (!action || typeof action !== 'object') {
    return { valid: false, error: 'Action must be an object.' };
  }

  if (!ACTION_TYPES.includes(action.type)) {
    return { valid: false, error: `Unsupported action type: "${String(action.type)}".` };
  }

  if (['click', 'type', 'select', 'highlight'].includes(action.type)) {
    if (!action.targetId || typeof action.targetId !== 'string') {
      return { valid: false, error: `Action "${action.type}" requires a targetId (e.g. "e3").` };
    }
  }

  if (action.type === 'type' && typeof action.value !== 'string') {
    return { valid: false, error: 'Action "type" requires a string value.' };
  }

  if (action.type === 'select' && typeof action.value !== 'string') {
    return { valid: false, error: 'Action "select" requires a string option value or label.' };
  }

  if (action.type === 'navigate' || action.type === 'open_tab') {
    if (!action.url || typeof action.url !== 'string') {
      return { valid: false, error: `Action "${action.type}" requires a valid URL.` };
    }
    try {
      const parsed = new URL(action.url);
      if (!SAFE_URL_PROTOCOLS.has(parsed.protocol)) {
        return {
          valid: false,
          error: `Blocked unsafe URL protocol "${parsed.protocol}". Only http/https URLs are allowed.`,
        };
      }
    } catch {
      return { valid: false, error: `Invalid URL "${action.url}".` };
    }
  }

  if (action.type === 'wait') {
    const ms = Number(action.ms ?? 1000);
    if (!Number.isFinite(ms) || ms < 0 || ms > 15000) {
      return { valid: false, error: 'Wait duration must be between 0 and 15000 ms.' };
    }
  }

  return { valid: true };
}

function matchesKeyword(text, keywords) {
  if (!text) return null;
  const lower = String(text).toLowerCase();
  return keywords.find((kw) => {
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(lower);
  }) || null;
}

/**
 * Classifies the risk level of a browser action using action type, element metadata, and origin context.
 * @param {object} action
 * @param {object|null} elementMeta
 * @param {string} currentOrigin
 * @returns {{ riskLevel: string, reasons: string[], isDestructive: boolean, blocked: boolean, blockReason?: string }}
 */
export function classifyActionRisk(action, elementMeta = null, currentOrigin = '') {
  const validation = validateAction(action);
  if (!validation.valid) {
    return {
      riskLevel: RISK_LEVELS.HIGH,
      reasons: [validation.error],
      isDestructive: true,
      blocked: true,
      blockReason: validation.error,
    };
  }

  const reasons = [];
  let riskLevel = RISK_LEVELS.LOW;
  let isDestructive = false;

  const elementText = [
    elementMeta?.label,
    elementMeta?.text,
    elementMeta?.placeholder,
    elementMeta?.name,
    elementMeta?.ariaLabel,
    action.description,
  ]
    .filter(Boolean)
    .join(' ');

  if (['scroll', 'wait', 'highlight'].includes(action.type)) {
    riskLevel = RISK_LEVELS.LOW;
    reasons.push(`Non-mutating "${action.type}" operation.`);
  } else if (['click', 'type', 'select', 'press_key', 'navigate', 'open_tab'].includes(action.type)) {
    riskLevel = RISK_LEVELS.MEDIUM;
    reasons.push(`Mutates page state or navigation via "${action.type}".`);
  }

  // Escalate to HIGH if typing into sensitive inputs
  if (action.type === 'type') {
    const inputType = String(elementMeta?.inputType || '').toLowerCase();
    const sensitiveMatch = matchesKeyword(elementText, SENSITIVE_INPUT_KEYWORDS);
    if (inputType === 'password' || sensitiveMatch) {
      riskLevel = RISK_LEVELS.HIGH;
      isDestructive = true;
      reasons.push(
        inputType === 'password'
          ? 'Targets a password field.'
          : `Targets potentially sensitive field ("${sensitiveMatch}").`
      );
    }
  }

  // Escalate to HIGH for submit buttons or destructive/financial/auth actions
  if (action.type === 'click' || action.type === 'press_key') {
    const inputType = String(elementMeta?.inputType || '').toLowerCase();
    const roleOrTag = `${elementMeta?.tag || ''} ${elementMeta?.role || ''}`.toLowerCase();
    const highMatch = matchesKeyword(elementText, HIGH_RISK_KEYWORDS);

    if (inputType === 'submit' || (action.type === 'press_key' && action.key === 'Enter')) {
      riskLevel = RISK_LEVELS.HIGH;
      reasons.push('Triggers form submission.');
    }

    if (highMatch) {
      riskLevel = RISK_LEVELS.HIGH;
      isDestructive = true;
      reasons.push(`Matched sensitive action keyword "${highMatch}" (${roleOrTag.trim() || 'element'}).`);
    }
  }

  // Cross-origin navigation notice
  if ((action.type === 'navigate' || action.type === 'open_tab') && currentOrigin) {
    try {
      const targetOrigin = new URL(action.url).origin;
      if (targetOrigin !== currentOrigin) {
        reasons.push(`Cross-origin navigation to ${targetOrigin}.`);
      }
    } catch {
      // Already validated above
    }
  }

  return {
    riskLevel,
    reasons,
    isDestructive,
    blocked: false,
  };
}

/**
 * Determines whether human confirmation is required before running an action.
 * High-risk and medium-risk actions ALWAYS require human approval.
 * @param {{ riskLevel: string, blocked?: boolean }} riskAssessment
 * @param {string} approvalMode
 * @returns {boolean}
 */
export function shouldRequireApproval(riskAssessment, approvalMode = APPROVAL_MODES.STRICT) {
  if (!riskAssessment || riskAssessment.blocked) {
    return true;
  }
  if (approvalMode === APPROVAL_MODES.AUTO_LOW_RISK) {
    return riskAssessment.riskLevel !== RISK_LEVELS.LOW;
  }
  return true;
}

/**
 * Produces a concise human-readable label describing an action for HITL cards and logs.
 * @param {object} action
 * @param {object|null} elementMeta
 * @returns {string}
 */
export function formatActionSummary(action, elementMeta = null) {
  const targetLabel =
    elementMeta?.label ||
    elementMeta?.text ||
    elementMeta?.placeholder ||
    action.targetId ||
    '';
  const shortTarget = targetLabel.length > 48 ? `${targetLabel.slice(0, 45)}...` : targetLabel;

  switch (action.type) {
    case 'click':
      return `Click "${shortTarget}" [${action.targetId}]`;
    case 'type':
      return `Type "${action.value}" into "${shortTarget}" [${action.targetId}]`;
    case 'select':
      return `Select "${action.value}" in "${shortTarget}" [${action.targetId}]`;
    case 'scroll': {
      const dir = action.direction || 'down';
      return dir === 'top' || dir === 'bottom'
        ? `Scroll to ${dir} of page`
        : `Scroll ${dir} (${action.amount || 500}px)`;
    }
    case 'navigate':
      return `Navigate current tab to ${action.url}`;
    case 'open_tab':
      return `Open new tab at ${action.url}`;
    case 'press_key':
      return `Press key "${action.key || 'Enter'}"${action.targetId ? ` on [${action.targetId}]` : ''}`;
    case 'highlight':
      return `Highlight "${shortTarget}" [${action.targetId}]`;
    case 'wait':
      return `Wait ${action.ms ?? 1000}ms`;
    default:
      return action.description || `Run ${action.type}`;
  }
}
