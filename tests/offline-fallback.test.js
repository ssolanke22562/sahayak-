import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLocalBrowserCommand, runOfflineAssistant } from '../shared/offline-fallback.js';

const mockSnapshot = {
  title: 'Renewable Energy Overview',
  url: 'https://energy.example.org/solar',
  viewport: { scrollPercent: 25 },
  selection: '',
  headings: [
    { level: 1, text: 'Solar Power Growth', inViewport: true },
    { level: 2, text: 'Battery Storage Costs', inViewport: false },
  ],
  visibleText:
    'Solar power capacity doubled over the last four years due to falling panel prices. Utility-scale solar now competes directly with fossil fuel generation in most regions.',
  pageText:
    'Solar power capacity doubled over the last four years due to falling panel prices. Utility-scale solar now competes directly with fossil fuel generation in most regions. Battery storage costs fell by forty percent, enabling reliable evening grid dispatch.',
  elements: [
    { id: 'e1', tag: 'input', inputType: 'search', label: 'Search articles', inViewport: true },
    { id: 'e2', tag: 'button', label: 'Subscribe Newsletter', inViewport: true },
    { id: 'e3', tag: 'select', label: 'Region Filter', inViewport: true },
  ],
};

test('runOfflineAssistant summarizes page with headings and takeaways', () => {
  const res = runOfflineAssistant('Summarize this page', mockSnapshot);
  assert.match(res.message, /Page Summary: Renewable Energy Overview/);
  assert.match(res.message, /Solar Power Growth/);
  assert.match(res.message, /Key Takeaways/);
  assert.equal(res.proposed_actions.length, 0);
});

test('runOfflineAssistant answers grounded questions from page text', () => {
  const res = runOfflineAssistant('What happened to battery storage costs?', mockSnapshot);
  assert.match(res.message, /Battery storage costs fell by forty percent/i);
});

test('parseLocalBrowserCommand extracts click, type, search, scroll, and navigate commands', () => {
  const clickActions = parseLocalBrowserCommand('click Subscribe Newsletter', mockSnapshot);
  assert.equal(clickActions[0].type, 'click');
  assert.equal(clickActions[0].targetId, 'e2');

  const searchActions = parseLocalBrowserCommand('search for wind energy', mockSnapshot);
  assert.equal(searchActions.length, 2);
  assert.equal(searchActions[0].type, 'type');
  assert.equal(searchActions[0].targetId, 'e1');
  assert.equal(searchActions[0].value, 'wind energy');
  assert.equal(searchActions[1].type, 'press_key');

  const scrollActions = parseLocalBrowserCommand('scroll down', mockSnapshot);
  assert.equal(scrollActions[0].type, 'scroll');
  assert.equal(scrollActions[0].direction, 'down');

  const navActions = parseLocalBrowserCommand('go to https://developer.chrome.com', mockSnapshot);
  assert.equal(navActions[0].type, 'navigate');
  assert.equal(navActions[0].url, 'https://developer.chrome.com');
});

test('runOfflineAssistant extracts tables into Markdown format', () => {
  const withTable = {
    ...mockSnapshot,
    tables: [{ headers: ['Source', 'Cost'], rows: [['Solar', '$30/MWh'], ['Wind', '$34/MWh']], inViewport: true }],
  };
  const res = runOfflineAssistant('Extract Table', withTable);
  assert.match(res.message, /\| Source \| Cost \|/);
  assert.match(res.message, /\| Solar \| \$30\/MWh \|/);
});
