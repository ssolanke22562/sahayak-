import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyActionRisk,
  formatActionSummary,
  shouldRequireApproval,
  validateAction,
} from '../shared/hitl-policy.js';
import { APPROVAL_MODES, RISK_LEVELS } from '../shared/constants.js';

test('validateAction rejects unsafe URL protocols and missing targets', () => {
  assert.equal(validateAction({ type: 'navigate', url: 'javascript:alert(1)' }).valid, false);
  assert.equal(validateAction({ type: 'open_tab', url: 'data:text/html,hi' }).valid, false);
  assert.equal(validateAction({ type: 'click' }).valid, false);
  assert.equal(validateAction({ type: 'navigate', url: 'https://example.com' }).valid, true);
});

test('classifyActionRisk marks scroll as low, search input as medium, and password/checkout as high', () => {
  const scrollRisk = classifyActionRisk({ type: 'scroll', direction: 'down' });
  assert.equal(scrollRisk.riskLevel, RISK_LEVELS.LOW);
  assert.equal(scrollRisk.blocked, false);

  const searchTypeRisk = classifyActionRisk(
    { type: 'type', targetId: 'e1', value: 'laptop' },
    { tag: 'input', inputType: 'search', label: 'Search products' }
  );
  assert.equal(searchTypeRisk.riskLevel, RISK_LEVELS.MEDIUM);

  const passwordRisk = classifyActionRisk(
    { type: 'type', targetId: 'e2', value: 'secret' },
    { tag: 'input', inputType: 'password', label: 'Password' }
  );
  assert.equal(passwordRisk.riskLevel, RISK_LEVELS.HIGH);
  assert.equal(passwordRisk.isDestructive, true);

  const checkoutRisk = classifyActionRisk(
    { type: 'click', targetId: 'e3' },
    { tag: 'button', text: 'Complete Purchase & Pay' }
  );
  assert.equal(checkoutRisk.riskLevel, RISK_LEVELS.HIGH);
  assert.equal(checkoutRisk.isDestructive, true);
});

test('shouldRequireApproval enforces strict HITL and never skips medium/high risk', () => {
  const low = { riskLevel: RISK_LEVELS.LOW, blocked: false };
  const medium = { riskLevel: RISK_LEVELS.MEDIUM, blocked: false };
  const high = { riskLevel: RISK_LEVELS.HIGH, blocked: false };

  assert.equal(shouldRequireApproval(low, APPROVAL_MODES.STRICT), true);
  assert.equal(shouldRequireApproval(low, APPROVAL_MODES.AUTO_LOW_RISK), false);
  assert.equal(shouldRequireApproval(medium, APPROVAL_MODES.AUTO_LOW_RISK), true);
  assert.equal(shouldRequireApproval(high, APPROVAL_MODES.AUTO_LOW_RISK), true);
});

test('formatActionSummary produces readable descriptions', () => {
  const summary = formatActionSummary(
    { type: 'click', targetId: 'e4' },
    { label: 'Sign In' }
  );
  assert.equal(summary, 'Click "Sign In" [e4]');
});
