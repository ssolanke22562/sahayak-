/**
 * Formats captured DOM & viewport snapshots into structured context for AI models and UI stats.
 */

import { CONTEXT_SCOPES } from './constants.js';

function truncateText(text, maxChars) {
  if (!text) return '';
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n... [truncated ${text.length - maxChars} chars]`;
}

/**
 * Formats a single interactive element into a compact prompt line.
 * @param {object} el
 * @returns {string}
 */
export function formatInteractiveElement(el) {
  const parts = [`[${el.id}]`];
  const tagDesc = el.inputType ? `${el.tag}[type=${el.inputType}]` : el.role && el.role !== el.tag ? `${el.tag}(${el.role})` : el.tag;
  parts.push(tagDesc);

  const label = el.label || el.text || el.ariaLabel || el.placeholder || el.name || '';
  if (label) {
    parts.push(`"${label.replace(/\s+/g, ' ').slice(0, 80)}"`);
  }

  if (el.value) {
    parts.push(`value="${String(el.value).slice(0, 60)}"`);
  }

  if (el.href && el.tag === 'a') {
    parts.push(`href="${String(el.href).slice(0, 80)}"`);
  }

  const flags = [];
  if (el.inViewport) flags.push('on-screen');
  if (el.disabled) flags.push('disabled');
  if (el.checked) flags.push('checked');
  if (el.focused) flags.push('focused');
  if (flags.length > 0) {
    parts.push(`{${flags.join(', ')}}`);
  }

  return parts.join(' ');
}

function formatTables(tables) {
  if (!Array.isArray(tables) || tables.length === 0) return '';
  return tables
    .slice(0, 5)
    .map((table, idx) => {
      const header = table.headers?.length ? `Headers: ${table.headers.join(' | ')}` : '';
      const rows = (table.rows || [])
        .slice(0, 12)
        .map((r) => `  - ${r.join(' | ')}`)
        .join('\n');
      return `Table ${idx + 1}${table.inViewport ? ' [on-screen]' : ''}:\n${[header, rows].filter(Boolean).join('\n')}`;
    })
    .join('\n\n');
}

/**
 * Formats a DOM snapshot into a structured text block for LLM prompts.
 * @param {object} snapshot
 * @param {object} options
 * @returns {string}
 */
export function formatContextForPrompt(snapshot, options = {}) {
  if (!snapshot) {
    return 'No active web page context is available.';
  }

  const scope = options.contextScope || CONTEXT_SCOPES.VIEWPORT_AND_PAGE;
  const maxPageChars = options.maxPageChars ?? 1500;
  const maxVisibleChars = options.maxVisibleChars ?? 1100;
  const maxElements = options.maxElements ?? 22;

  const lines = [];
  lines.push('=== ACTIVE BROWSER TAB ===');
  lines.push(`Title: ${snapshot.title || '(untitled)'}`);
  lines.push(`URL: ${snapshot.url || '(unknown)'}`);

  if (snapshot.viewport) {
    const vp = snapshot.viewport;
    lines.push(
      `Viewport: ${vp.width}x${vp.height} | Scroll: ${vp.scrollPercent ?? 0}% (${vp.scrollY ?? 0}px / ${vp.scrollHeight ?? 0}px)`
    );
  }

  if (snapshot.selection) {
    lines.push('');
    lines.push('=== USER HIGHLIGHTED SELECTION ===');
    lines.push(truncateText(snapshot.selection, 700));
  }

  if (Array.isArray(snapshot.headings) && snapshot.headings.length > 0) {
    lines.push('');
    lines.push('=== PAGE HEADINGS ===');
    lines.push(
      snapshot.headings
        .slice(0, 10)
        .map((h) => `${'#'.repeat(Math.min(Math.max(h.level || 2, 1), 4))} ${h.text}${h.inViewport ? ' [on-screen]' : ''}`)
        .join('\n')
    );
  }

  const tableBlock = formatTables(snapshot.tables);
  if (tableBlock) {
    lines.push('');
    lines.push('=== DETECTED TABLES ===');
    lines.push(truncateText(tableBlock, 650));
  }

  if (scope !== CONTEXT_SCOPES.FULL_PAGE && snapshot.visibleText) {
    lines.push('');
    lines.push('=== CURRENTLY VISIBLE ON SCREEN (VIEWPORT) ===');
    lines.push(truncateText(snapshot.visibleText, maxVisibleChars));
  }

  if (scope !== CONTEXT_SCOPES.VIEWPORT_ONLY && snapshot.pageText) {
    // Avoid duplicating identical visible text when pageText starts with it
    let pageBody = snapshot.pageText;
    if (
      scope === CONTEXT_SCOPES.VIEWPORT_AND_PAGE &&
      snapshot.visibleText &&
      pageBody.startsWith(snapshot.visibleText) &&
      pageBody.length > snapshot.visibleText.length + 120
    ) {
      pageBody = `[...skipping repeated on-screen text...]\n${pageBody.slice(snapshot.visibleText.length).trimStart()}`;
    }
    lines.push('');
    lines.push('=== FULL PAGE CONTENT ===');
    lines.push(truncateText(pageBody, maxPageChars));
  }

  if (Array.isArray(snapshot.elements) && snapshot.elements.length > 0) {
    lines.push('');
    lines.push('=== INTERACTIVE ELEMENTS (use [id] as targetId) ===');
    const sorted = [...snapshot.elements].sort((a, b) => Number(Boolean(b.inViewport)) - Number(Boolean(a.inViewport)));
    lines.push(sorted.slice(0, maxElements).map(formatInteractiveElement).join('\n'));
  }

  return lines.join('\n');
}

/**
 * Computes compact summary stats for displaying the Context Used pill in the Side Panel.
 * @param {object|null} snapshot
 * @returns {object}
 */
export function summarizeSnapshotStats(snapshot) {
  if (!snapshot) {
    return {
      available: false,
      visibleChars: 0,
      totalChars: 0,
      elementCount: 0,
      visibleElementCount: 0,
      hasSelection: false,
      headingsCount: 0,
      tablesCount: 0,
      scrollPercent: 0,
    };
  }

  const elements = Array.isArray(snapshot.elements) ? snapshot.elements : [];
  const visibleElementCount = elements.filter((e) => e.inViewport).length;

  return {
    available: true,
    visibleChars: (snapshot.visibleText || '').length,
    totalChars: (snapshot.pageText || '').length,
    elementCount: elements.length,
    visibleElementCount,
    hasSelection: Boolean(snapshot.selection && snapshot.selection.trim().length > 0),
    headingsCount: Array.isArray(snapshot.headings) ? snapshot.headings.length : 0,
    tablesCount: Array.isArray(snapshot.tables) ? snapshot.tables.length : 0,
    scrollPercent: snapshot.viewport?.scrollPercent ?? 0,
  };
}
