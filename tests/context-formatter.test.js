import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatContextForPrompt,
  summarizeSnapshotStats,
} from '../shared/context-formatter.js';
import { CONTEXT_SCOPES } from '../shared/constants.js';

const sampleSnapshot = {
  title: 'Sahayak Docs',
  url: 'https://example.com/docs',
  viewport: { width: 1280, height: 800, scrollY: 120, scrollHeight: 2400, scrollPercent: 8 },
  selection: 'Human-in-the-loop approval ensures safe execution.',
  headings: [
    { level: 1, text: 'Getting Started', inViewport: true },
    { level: 2, text: 'API Reference', inViewport: false },
  ],
  tables: [
    { headers: ['Plan', 'Price'], rows: [['Free', '$0'], ['Pro', '$12']], inViewport: true },
  ],
  visibleText: 'Visible screen text about Getting Started.',
  pageText: 'Full page text covering Getting Started and API Reference.',
  elements: [
    { id: 'e1', tag: 'input', inputType: 'search', label: 'Search docs', inViewport: true },
    { id: 'e2', tag: 'a', label: 'Download SDK', href: 'https://example.com/sdk', inViewport: false },
  ],
};

test('formatContextForPrompt respects contextScope and includes elements & selection', () => {
  const both = formatContextForPrompt(sampleSnapshot, { contextScope: CONTEXT_SCOPES.VIEWPORT_AND_PAGE });
  assert.match(both, /CURRENTLY VISIBLE ON SCREEN/);
  assert.match(both, /FULL PAGE CONTENT/);
  assert.match(both, /DETECTED TABLES/);
  assert.match(both, /Plan \| Price/);
  assert.match(both, /USER HIGHLIGHTED SELECTION/);
  assert.match(both, /\[e1\] input\[type=search\] "Search docs" \{on-screen\}/);

  const viewportOnly = formatContextForPrompt(sampleSnapshot, { contextScope: CONTEXT_SCOPES.VIEWPORT_ONLY });
  assert.match(viewportOnly, /CURRENTLY VISIBLE ON SCREEN/);
  assert.doesNotMatch(viewportOnly, /FULL PAGE CONTENT/);
});

test('summarizeSnapshotStats reports counts accurately', () => {
  const stats = summarizeSnapshotStats(sampleSnapshot);
  assert.equal(stats.available, true);
  assert.equal(stats.elementCount, 2);
  assert.equal(stats.visibleElementCount, 1);
  assert.equal(stats.hasSelection, true);
  assert.equal(stats.headingsCount, 2);
  assert.equal(stats.scrollPercent, 8);
});
