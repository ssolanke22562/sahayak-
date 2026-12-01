/**
 * Core Agent Engine for Sahayak.
 * Builds grounded prompts from on-screen context + optional personal profile,
 * invokes the AI provider, and attaches Human-in-the-Loop (HITL) risk assessments.
 */

import { formatContextForPrompt } from './context-formatter.js';
import {
  classifyActionRisk,
  formatActionSummary,
  shouldRequireApproval,
} from './hitl-policy.js';
import { callAIProvider } from './ai-client.js';
import { APPROVAL_MODES } from './constants.js';

export const SAHAYAK_SYSTEM_PROMPT = `You are Sahayak, a concise, safety-conscious Chrome side-panel AI browser agent.
Capabilities: summarize pages & action items, answer grounded questions from on-screen/page context, extract Markdown tables, draft replies into visible boxes (never auto-send), and fill/click/scroll via HITL approval.

Respond ONLY with one valid JSON object:
{
  "thought": "brief reasoning",
  "message": "markdown answer for the user",
  "proposed_actions": [
    {
      "type": "click|type|select|scroll|navigate|open_tab|press_key|wait|highlight",
      "targetId": "e1",
      "value": "text or option",
      "url": "https://...",
      "direction": "down|up|top|bottom",
      "amount": 500,
      "key": "Enter|Escape|Tab",
      "ms": 1000,
      "description": "short reason"
    }
  ],
  "done": true
}

Rules:
- Use only [id] values from INTERACTIVE ELEMENTS. Propose 1-5 actions; never auto-submit/send.
- Set "done": false only when you must inspect the updated page after actions run; otherwise true.
- Never invent URLs, element IDs, or page facts.`;

function createActionId(index) {
  const rand = Math.random().toString(36).slice(2, 7);
  return `act_${Date.now()}_${index}_${rand}`;
}

/**
 * Evaluates and enriches raw proposed actions with element metadata and HITL policy checks.
 * @param {Array<object>} rawActions
 * @param {object|null} snapshot
 * @param {string} approvalMode
 * @returns {Array<object>}
 */
export function prepareActionsWithHITL(rawActions, snapshot, approvalMode = APPROVAL_MODES.STRICT) {
  if (!Array.isArray(rawActions) || rawActions.length === 0) {
    return [];
  }

  const elementsById = new Map(
    (snapshot?.elements || []).map((el) => [el.id, el])
  );

  let currentOrigin = '';
  if (snapshot?.url) {
    try {
      currentOrigin = new URL(snapshot.url).origin;
    } catch {
      currentOrigin = '';
    }
  }

  return rawActions.map((rawAction, idx) => {
    const action = { ...rawAction };
    const elementMeta = action.targetId ? elementsById.get(action.targetId) || null : null;
    const riskAssessment = classifyActionRisk(action, elementMeta, currentOrigin);
    const requiresApproval = shouldRequireApproval(riskAssessment, approvalMode);

    return {
      actionId: createActionId(idx),
      action,
      elementMeta,
      summary: formatActionSummary(action, elementMeta),
      riskLevel: riskAssessment.riskLevel,
      reasons: riskAssessment.reasons,
      isDestructive: riskAssessment.isDestructive,
      blocked: riskAssessment.blocked,
      blockReason: riskAssessment.blockReason || null,
      requiresApproval,
      status: riskAssessment.blocked ? 'blocked' : requiresApproval ? 'pending' : 'auto_ready',
    };
  });
}

/**
 * Runs a single planning turn of the Sahayak agent.
 * @param {object} params
 * @returns {Promise<object>}
 */
export async function planAgentTurn({
  userPrompt,
  history = [],
  snapshot = null,
  actionResults = [],
  settings = {},
  fetchImpl = globalThis.fetch,
}) {
  const contextBlock = formatContextForPrompt(snapshot, {
    contextScope: settings.contextScope,
  });

  const recentHistory = history
    .slice(-4)
    .map((m) => {
      const raw = String(m.content || '');
      return {
        role: m.role === 'assistant' ? 'assistant' : 'user',
        content: raw.length > 600 ? `${raw.slice(0, 600)}...` : raw,
      };
    });

  const profileBlock = settings.userProfile?.trim()
    ? `\n\n=== USER PROFILE & PREFERENCES (use only when helpful for forms/drafts) ===\n${settings.userProfile.trim().slice(0, 1200)}`
    : '';

  const observationBlock =
    actionResults.length > 0
      ? `\n\n=== RECENT ACTION EXECUTION RESULTS ===\n${actionResults
          .map((r) => `- ${r.summary}: ${r.ok ? `SUCCESS (${r.detail || 'done'})` : `FAILED (${r.error || 'unknown error'})`}`)
          .join('\n')}`
      : '';

  const groundedTurnMessage = [
    `USER REQUEST:\n${userPrompt}`,
    profileBlock,
    observationBlock,
    `\n=== LIVE ON-SCREEN & PAGE CONTEXT ===\n${contextBlock}`,
  ]
    .filter(Boolean)
    .join('\n');

  const messages = [
    ...recentHistory,
    { role: 'user', content: groundedTurnMessage },
  ];

  const aiResult = await callAIProvider({
    settings,
    systemPrompt: SAHAYAK_SYSTEM_PROMPT,
    messages,
    snapshot,
    userPrompt,
    fetchImpl,
  });

  const preparedActions = prepareActionsWithHITL(
    aiResult.proposed_actions,
    snapshot,
    settings.approvalMode || APPROVAL_MODES.STRICT
  );

  return {
    thought: aiResult.thought,
    message: aiResult.message,
    actions: preparedActions,
    done: aiResult.done || preparedActions.length === 0,
    provider: aiResult.provider,
    keyIndexUsed: aiResult.keyIndexUsed || 0,
    usage: aiResult.usage,
  };
}
