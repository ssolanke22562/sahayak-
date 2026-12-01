import test from 'node:test';
import assert from 'node:assert/strict';
import { planAgentTurn, prepareActionsWithHITL } from '../shared/agent-engine.js';
import { APPROVAL_MODES, PROVIDERS, RISK_LEVELS } from '../shared/constants.js';

const snapshot = {
  title: 'Account Portal',
  url: 'https://portal.example.com/settings',
  viewport: { width: 1200, height: 800, scrollPercent: 0 },
  visibleText: 'Account Settings. Update email or delete account.',
  pageText: 'Account Settings. Update email or delete account.',
  elements: [
    { id: 'e1', tag: 'input', inputType: 'password', label: 'Current Password', inViewport: true },
    { id: 'e2', tag: 'button', label: 'Delete Account', inViewport: true },
  ],
};

test('prepareActionsWithHITL attaches risk levels and blocks unsafe URLs', () => {
  const prepared = prepareActionsWithHITL(
    [
      { type: 'type', targetId: 'e1', value: 'hunter2' },
      { type: 'click', targetId: 'e2' },
      { type: 'navigate', url: 'javascript:void(0)' },
    ],
    snapshot,
    APPROVAL_MODES.STRICT
  );

  assert.equal(prepared[0].riskLevel, RISK_LEVELS.HIGH);
  assert.equal(prepared[0].requiresApproval, true);

  assert.equal(prepared[1].riskLevel, RISK_LEVELS.HIGH);
  assert.equal(prepared[1].isDestructive, true);

  assert.equal(prepared[2].blocked, true);
  assert.equal(prepared[2].status, 'blocked');
});

test('planAgentTurn runs end-to-end with mocked AI provider, userProfile, and HITL output', async () => {
  let sentBody = null;
  const mockFetch = async (_url, init) => {
    sentBody = JSON.parse(init.body);
    return {
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: JSON.stringify({
                thought: 'User asked to delete account; must request explicit approval.',
                message: 'Please confirm before I click **Delete Account**.',
                proposed_actions: [{ type: 'click', targetId: 'e2', description: 'Click Delete Account' }],
                done: false,
              }),
            },
          },
        ],
      }),
    };
  };

  const turn = await planAgentTurn({
    userPrompt: 'Click Delete Account',
    snapshot,
    settings: {
      provider: PROVIDERS.OPENAI,
      apiKeys: ['sk-mock'],
      model: 'gpt-4o-mini',
      userProfile: 'Name: Alex Rao',
      approvalMode: APPROVAL_MODES.STRICT,
    },
    fetchImpl: mockFetch,
  });

  assert.match(sentBody.messages[1].content, /Name: Alex Rao/);
  assert.equal(turn.actions.length, 1);
  assert.equal(turn.actions[0].riskLevel, RISK_LEVELS.HIGH);
  assert.equal(turn.actions[0].requiresApproval, true);
  assert.equal(turn.actions[0].summary, 'Click "Delete Account" [e2]');
  assert.equal(turn.done, false);
});
