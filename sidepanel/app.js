import {
  APPROVAL_MODES,
  DEFAULT_SETTINGS,
  MSG,
  PROVIDERS,
  PROVIDER_DEFAULTS,
} from '../shared/constants.js';
import { summarizeSnapshotStats } from '../shared/context-formatter.js';
import { planAgentTurn } from '../shared/agent-engine.js';
import { classifyActionRisk, formatActionSummary } from '../shared/hitl-policy.js';

const STORAGE_KEY = 'sahayak_settings_v1';

const state = {
  settings: { ...DEFAULT_SETTINGS },
  snapshot: null,
  activeTab: null,
  history: [],
  running: false,
  aborted: false,
  pendingRejectCallbacks: new Set(),
};

const els = {
  providerBadge: document.getElementById('providerBadge'),
  inspectBtn: document.getElementById('inspectBtn'),
  clearChatBtn: document.getElementById('clearChatBtn'),
  settingsBtn: document.getElementById('settingsBtn'),
  contextDot: document.getElementById('contextDot'),
  contextPageTitle: document.getElementById('contextPageTitle'),
  contextPageStats: document.getElementById('contextPageStats'),
  refreshContextBtn: document.getElementById('refreshContextBtn'),
  chatStream: document.getElementById('chatStream'),
  agentStatusBar: document.getElementById('agentStatusBar'),
  agentStatusText: document.getElementById('agentStatusText'),
  stopAgentBtn: document.getElementById('stopAgentBtn'),
  promptInput: document.getElementById('promptInput'),
  sendBtn: document.getElementById('sendBtn'),
  hitlModeLabel: document.getElementById('hitlModeLabel'),
  inspectorDrawer: document.getElementById('inspectorDrawer'),
  contextScopeSelect: document.getElementById('contextScopeSelect'),
  inspectorMeta: document.getElementById('inspectorMeta'),
  inspectorSelection: document.getElementById('inspectorSelection'),
  inspectorVisibleText: document.getElementById('inspectorVisibleText'),
  inspectorElCount: document.getElementById('inspectorElCount'),
  inspectorElements: document.getElementById('inspectorElements'),
  settingsDrawer: document.getElementById('settingsDrawer'),
  settingsForm: document.getElementById('settingsForm'),
  providerSelect: document.getElementById('providerSelect'),
  apiKeyGroup: document.getElementById('apiKeyGroup'),
  apiKeyInput1: document.getElementById('apiKeyInput1'),
  apiKeyInput2: document.getElementById('apiKeyInput2'),
  apiKeyInput3: document.getElementById('apiKeyInput3'),
  modelInput: document.getElementById('modelInput'),
  baseUrlGroup: document.getElementById('baseUrlGroup'),
  baseUrlInput: document.getElementById('baseUrlInput'),
  userProfileInput: document.getElementById('userProfileInput'),
  approvalModeSelect: document.getElementById('approvalModeSelect'),
  maxStepsInput: document.getElementById('maxStepsInput'),
  settingsSavedMsg: document.getElementById('settingsSavedMsg'),
};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdown(escapedLine) {
  return escapedLine
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>'
    );
}

/**
 * Safely renders lightweight Markdown (including pipe tables) into HTML after escaping all raw HTML.
 */
function renderMarkdownSafe(raw) {
  const lines = escapeHtml(raw).split('\n');
  const out = [];
  let inList = false;
  let tableRows = [];

  const closeList = () => {
    if (inList) {
      out.push('</ul>');
      inList = false;
    }
  };

  const flushTable = () => {
    if (tableRows.length === 0) return;
    const parsed = tableRows.map((row) =>
      row
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim())
    );
    const isSeparator = (cells) => cells.every((c) => /^:?-{2,}:?$/.test(c));
    let html = '<table>';
    if (parsed.length >= 2 && isSeparator(parsed[1])) {
      html += `<thead><tr>${parsed[0].map((c) => `<th>${formatInlineMarkdown(c)}</th>`).join('')}</tr></thead><tbody>`;
      for (let i = 2; i < parsed.length; i++) {
        html += `<tr>${parsed[i].map((c) => `<td>${formatInlineMarkdown(c)}</td>`).join('')}</tr>`;
      }
      html += '</tbody>';
    } else {
      html += '<tbody>';
      for (const r of parsed) {
        html += `<tr>${r.map((c) => `<td>${formatInlineMarkdown(c)}</td>`).join('')}</tr>`;
      }
      html += '</tbody>';
    }
    html += '</table>';
    out.push(html);
    tableRows = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\|.+\|$/.test(trimmed)) {
      closeList();
      tableRows.push(trimmed);
      continue;
    }
    flushTable();

    if (!trimmed) {
      closeList();
      continue;
    }

    if (trimmed.startsWith('### ')) {
      closeList();
      out.push(`<h3>${formatInlineMarkdown(trimmed.slice(4))}</h3>`);
    } else if (trimmed.startsWith('## ')) {
      closeList();
      out.push(`<h3>${formatInlineMarkdown(trimmed.slice(3))}</h3>`);
    } else if (trimmed.startsWith('#### ')) {
      closeList();
      out.push(`<h4>${formatInlineMarkdown(trimmed.slice(5))}</h4>`);
    } else if (trimmed.startsWith('&gt; ')) {
      closeList();
      out.push(`<blockquote>${formatInlineMarkdown(trimmed.slice(5))}</blockquote>`);
    } else if (/^[-*]\s+/.test(trimmed)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${formatInlineMarkdown(trimmed.replace(/^[-*]\s+/, ''))}</li>`);
    } else {
      closeList();
      out.push(`<p>${formatInlineMarkdown(trimmed)}</p>`);
    }
  }
  closeList();
  flushTable();
  return out.join('');
}

function extractMarkdownTableCsv(markdownText) {
  const lines = String(markdownText || '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => /^\|.+\|$/.test(l));
  if (lines.length < 2) return null;

  const csvRows = [];
  for (const line of lines) {
    const cells = line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
    if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
    csvRows.push(
      cells.map((c) => `"${c.replace(/"/g, '""')}"`).join(',')
    );
  }
  return csvRows.length >= 2 ? csvRows.join('\n') : null;
}

function scrollChatToBottom() {
  els.chatStream.scrollTop = els.chatStream.scrollHeight;
}

function setAgentBusy(busy, statusText = 'Working...') {
  state.running = busy;
  els.sendBtn.disabled = busy;
  els.agentStatusBar.classList.toggle('hidden', !busy);
  els.agentStatusText.textContent = statusText;
}

async function loadLocalDevDefaults() {
  try {
    const url = chrome.runtime.getURL('config.local.json');
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

async function loadSettings() {
  try {
    const stored = await chrome.storage.local.get(STORAGE_KEY);
    if (stored?.[STORAGE_KEY]) {
      state.settings = { ...DEFAULT_SETTINGS, ...stored[STORAGE_KEY] };
      // Upgrade retired Groq default model transparently if cached earlier
      if (state.settings.provider === PROVIDERS.GROQ && state.settings.model === 'llama-3.3-70b-versatile') {
        state.settings.model = PROVIDER_DEFAULTS[PROVIDERS.GROQ].model;
        await chrome.storage.local.set({ [STORAGE_KEY]: state.settings }).catch(() => {});
      }
    } else {
      const localDefaults = await loadLocalDevDefaults();
      if (localDefaults) {
        state.settings = { ...DEFAULT_SETTINGS, ...localDefaults };
        await chrome.storage.local.set({ [STORAGE_KEY]: state.settings }).catch(() => {});
      }
    }
  } catch {
    state.settings = { ...DEFAULT_SETTINGS };
  }
  applySettingsToUI();
}

async function saveSettings(nextSettings) {
  state.settings = { ...DEFAULT_SETTINGS, ...nextSettings };
  await chrome.storage.local.set({ [STORAGE_KEY]: state.settings });
  applySettingsToUI();
}

function applySettingsToUI() {
  const s = state.settings;
  const preset = PROVIDER_DEFAULTS[s.provider] || PROVIDER_DEFAULTS[PROVIDERS.OFFLINE];
  els.providerBadge.textContent =
    s.provider === PROVIDERS.OFFLINE ? 'Local Mode' : preset.label.split(' ')[0];

  els.hitlModeLabel.textContent =
    s.approvalMode === APPROVAL_MODES.STRICT
      ? 'HITL: Ask before every action'
      : 'HITL: Auto low-risk scroll/wait';

  els.providerSelect.value = s.provider;
  const keys = Array.isArray(s.apiKeys) ? s.apiKeys : [s.apiKey || '', '', ''];
  els.apiKeyInput1.value = keys[0] || s.apiKey || '';
  els.apiKeyInput2.value = keys[1] || '';
  els.apiKeyInput3.value = keys[2] || '';
  els.modelInput.value = s.model || preset.model;
  els.baseUrlInput.value = s.baseUrl || preset.baseUrl;
  els.userProfileInput.value = s.userProfile || '';
  els.approvalModeSelect.value = s.approvalMode || APPROVAL_MODES.STRICT;
  els.maxStepsInput.value = String(s.maxSteps || 8);
  els.contextScopeSelect.value = s.contextScope || DEFAULT_SETTINGS.contextScope;

  els.apiKeyGroup.classList.toggle('hidden', !preset.requiresKey);
  els.baseUrlGroup.classList.toggle(
    'hidden',
    s.provider === PROVIDERS.OFFLINE
  );
}

function renderContextBar(result) {
  if (!result || !result.ok) {
    state.snapshot = null;
    state.activeTab = result?.tab || null;
    els.contextDot.className = 'status-dot error';
    els.contextPageTitle.textContent = result?.tab?.title || 'Page Context Unavailable';
    els.contextPageStats.textContent = result?.error || 'Switch to a standard website tab';
    renderInspector();
    return;
  }

  state.snapshot = result.snapshot;
  state.activeTab = result.tab;
  const stats = summarizeSnapshotStats(result.snapshot);
  els.contextDot.className = 'status-dot connected';
  els.contextPageTitle.textContent = result.snapshot.title || result.tab?.title || result.snapshot.url;

  const parts = [
    `${stats.visibleChars.toLocaleString()} visible chars`,
    `${stats.visibleElementCount}/${stats.elementCount} controls`,
    `${stats.scrollPercent}% scroll`,
  ];
  if (stats.hasSelection) parts.push('Selection active');
  els.contextPageStats.textContent = parts.join(' · ');
  renderInspector();
}

function renderInspector() {
  const snap = state.snapshot;
  if (!snap) {
    els.inspectorMeta.innerHTML = '<p class="field-help">No page snapshot captured yet.</p>';
    els.inspectorSelection.textContent = '(none)';
    els.inspectorVisibleText.textContent = '(empty)';
    els.inspectorElCount.textContent = '0';
    els.inspectorElements.innerHTML = '';
    return;
  }

  els.inspectorMeta.innerHTML = `
    <div class="field-help"><strong>URL:</strong> ${escapeHtml(snap.url)}</div>
    <div class="field-help"><strong>Viewport:</strong> ${snap.viewport?.width}x${snap.viewport?.height} · Scroll ${snap.viewport?.scrollPercent ?? 0}%</div>
  `;
  els.inspectorSelection.textContent = snap.selection || '(none)';
  els.inspectorVisibleText.textContent = snap.visibleText || '(no visible text captured)';
  const elements = snap.elements || [];
  els.inspectorElCount.textContent = String(elements.length);

  els.inspectorElements.innerHTML = '';
  for (const el of elements.slice(0, 60)) {
    const row = document.createElement('div');
    row.className = 'inspector-el-item';
    const labelText = el.label || el.text || el.placeholder || el.name || '(unlabeled)';
    row.innerHTML = `
      <span class="inspector-el-label">
        <strong>[${escapeHtml(el.id)}]</strong>
        <code>${escapeHtml(el.tag)}</code>
        ${escapeHtml(labelText)}
        ${el.inViewport ? '<em>(on-screen)</em>' : ''}
      </span>
      <button class="mini-btn" type="button">Highlight</button>
    `;
    row.querySelector('button').addEventListener('click', () => {
      chrome.runtime.sendMessage({
        type: MSG.HIGHLIGHT_ELEMENT,
        tabId: state.activeTab?.id,
        targetId: el.id,
        label: `[${el.id}] ${labelText.slice(0, 32)}`,
      });
    });
    els.inspectorElements.appendChild(row);
  }
}

async function syncContext() {
  els.contextDot.className = 'status-dot';
  els.contextPageStats.textContent = 'Syncing on-screen context...';
  try {
    const res = await chrome.runtime.sendMessage({ type: MSG.GET_ACTIVE_CONTEXT });
    renderContextBar(res);
    return res;
  } catch (err) {
    const fallback = { ok: false, error: err?.message || 'Context sync failed.' };
    renderContextBar(fallback);
    return fallback;
  }
}

function appendUserMessage(text) {
  const div = document.createElement('div');
  div.className = 'msg msg-user';
  div.textContent = text;
  els.chatStream.appendChild(div);
  scrollChatToBottom();
}

function appendSystemMessage(text) {
  const div = document.createElement('div');
  div.className = 'msg msg-system';
  div.textContent = text;
  els.chatStream.appendChild(div);
  scrollChatToBottom();
}

function appendErrorMessage(text) {
  const div = document.createElement('div');
  div.className = 'msg msg-error';
  div.textContent = text;
  els.chatStream.appendChild(div);
  scrollChatToBottom();
}

function appendAssistantMessage(markdownText, snapshotStats, keyIndexUsed = 0) {
  const wrapper = document.createElement('div');
  wrapper.className = 'msg msg-assistant';

  const body = document.createElement('div');
  body.className = 'msg-body';
  body.innerHTML = renderMarkdownSafe(markdownText);
  wrapper.appendChild(body);

  const footerRow = document.createElement('div');
  footerRow.className = 'msg-footer-row';

  if (snapshotStats?.available) {
    const pill = document.createElement('div');
    pill.className = 'context-pill';
    const keySuffix = keyIndexUsed > 1 ? ` · Failover Key #${keyIndexUsed}` : '';
    pill.textContent = `Context: ${snapshotStats.visibleChars} visible chars · ${snapshotStats.visibleElementCount} controls${snapshotStats.hasSelection ? ' · Selection' : ''}${keySuffix}`;
    footerRow.appendChild(pill);
  }

  const utilBox = document.createElement('div');
  utilBox.className = 'msg-util-actions';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'msg-util-btn';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(markdownText).catch(() => {});
    copyBtn.textContent = 'Copied!';
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1400);
  });
  utilBox.appendChild(copyBtn);

  const csvData = extractMarkdownTableCsv(markdownText);
  if (csvData) {
    const csvBtn = document.createElement('button');
    csvBtn.type = 'button';
    csvBtn.className = 'msg-util-btn';
    csvBtn.textContent = 'Download CSV';
    csvBtn.addEventListener('click', () => {
      const blob = new Blob([csvData], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sahayak-table-${Date.now()}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    });
    utilBox.appendChild(csvBtn);
  }

  footerRow.appendChild(utilBox);
  wrapper.appendChild(footerRow);

  els.chatStream.appendChild(wrapper);
  scrollChatToBottom();
}

async function executeApprovedAction(action) {
  return await chrome.runtime.sendMessage({
    type: MSG.EXECUTE_ACTION,
    tabId: state.activeTab?.id,
    action,
  });
}

/**
 * Renders an interactive HITL Approval Card and waits for the human decision.
 */
function requestHumanApprovalCard(prepared) {
  return new Promise((resolve) => {
    const card = document.createElement('div');
    card.className = `hitl-card risk-${prepared.riskLevel}`;

    const editableField =
      prepared.action.type === 'type' ||
      prepared.action.type === 'select' ||
      prepared.action.type === 'navigate' ||
      prepared.action.type === 'open_tab';
    const editableKey =
      prepared.action.type === 'navigate' || prepared.action.type === 'open_tab'
        ? 'url'
        : 'value';

    card.innerHTML = `
      <div class="hitl-header">
        <div class="hitl-badges">
          <span class="action-type-badge">${escapeHtml(prepared.action.type)}</span>
          <span class="risk-badge ${escapeHtml(prepared.riskLevel)}">${escapeHtml(prepared.riskLevel)} risk</span>
        </div>
        <span class="muted" style="font-size:10.5px;">Awaiting approval</span>
      </div>
      <div class="hitl-summary">${escapeHtml(prepared.summary)}</div>
      <div class="hitl-reasons">${escapeHtml(prepared.reasons.join(' '))}</div>
      ${
        editableField
          ? `<div class="hitl-edit-box">
               <label>Review / edit ${editableKey === 'url' ? 'destination URL' : 'value'} before running:</label>
               <input type="text" class="hitl-param-input" value="${escapeHtml(prepared.action[editableKey] || '')}" />
             </div>`
          : ''
      }
      <div class="hitl-actions">
        ${prepared.action.targetId ? `<button type="button" class="btn-preview">Preview on Page</button>` : ''}
        <button type="button" class="btn-approve">Approve &amp; Run</button>
        <button type="button" class="btn-reject">Reject</button>
      </div>
    `;

    els.chatStream.appendChild(card);
    scrollChatToBottom();

    const previewBtn = card.querySelector('.btn-preview');
    const approveBtn = card.querySelector('.btn-approve');
    const rejectBtn = card.querySelector('.btn-reject');
    const paramInput = card.querySelector('.hitl-param-input');
    const actionsRow = card.querySelector('.hitl-actions');
    const headerStatus = card.querySelector('.hitl-header .muted');

    if (previewBtn) {
      previewBtn.addEventListener('click', () => {
        chrome.runtime.sendMessage({
          type: MSG.HIGHLIGHT_ELEMENT,
          tabId: state.activeTab?.id,
          targetId: prepared.action.targetId,
          label: `Pending: ${prepared.action.type}`,
          scrollIntoView: true,
        });
      });
    }

    const cleanupPending = () => {
      state.pendingRejectCallbacks.delete(rejectHandler);
    };

    const finishCard = (cls, noteText, noteClass) => {
      card.classList.add(cls);
      actionsRow.remove();
      if (paramInput) paramInput.disabled = true;
      headerStatus.textContent = noteClass === 'ok' ? 'Executed' : noteClass === 'err' ? 'Failed' : 'Rejected';
      const note = document.createElement('div');
      note.className = `hitl-status-note ${noteClass}`;
      note.textContent = noteText;
      card.appendChild(note);
      chrome.runtime.sendMessage({ type: MSG.CLEAR_HIGHLIGHTS, tabId: state.activeTab?.id }).catch(() => {});
      scrollChatToBottom();
    };

    const rejectHandler = (reason = 'Rejected by user') => {
      cleanupPending();
      finishCard('resolved-rejected', reason, 'skip');
      resolve({
        approved: false,
        ok: false,
        summary: prepared.summary,
        error: reason,
      });
    };

    state.pendingRejectCallbacks.add(rejectHandler);

    rejectBtn.addEventListener('click', () => rejectHandler('Rejected by user'));

    approveBtn.addEventListener('click', async () => {
      cleanupPending();
      approveBtn.disabled = true;
      rejectBtn.disabled = true;
      approveBtn.textContent = 'Running...';

      const finalAction = { ...prepared.action };
      if (paramInput) {
        finalAction[editableKey] = paramInput.value;
      }

      const recheck = classifyActionRisk(finalAction, prepared.elementMeta);
      if (recheck.blocked) {
        finishCard('resolved-rejected', `Blocked: ${recheck.blockReason}`, 'err');
        resolve({
          approved: true,
          ok: false,
          summary: formatActionSummary(finalAction, prepared.elementMeta),
          error: recheck.blockReason,
        });
        return;
      }

      const execRes = await executeApprovedAction(finalAction);
      const finalSummary = formatActionSummary(finalAction, prepared.elementMeta);

      if (execRes?.ok) {
        finishCard('resolved-approved', `Approved & executed: ${execRes.detail || finalSummary}`, 'ok');
      } else {
        finishCard('resolved-rejected', `Failed: ${execRes?.error || 'Execution error'}`, 'err');
      }

      resolve({
        approved: true,
        ok: Boolean(execRes?.ok),
        summary: finalSummary,
        detail: execRes?.detail || '',
        error: execRes?.error || '',
      });
    });
  });
}

async function handlePromptSubmit(rawPrompt) {
  const prompt = String(rawPrompt || '').trim();
  if (!prompt || state.running) return;

  state.aborted = false;
  appendUserMessage(prompt);
  state.history.push({ role: 'user', content: prompt });

  setAgentBusy(true, 'Reading on-screen context...');
  await syncContext();

  let step = 0;
  let lastActionResults = [];
  const maxSteps = Math.min(Math.max(Number(state.settings.maxSteps || 8), 1), 15);

  try {
    while (!state.aborted && step < maxSteps) {
      step += 1;
      setAgentBusy(true, step === 1 ? 'Thinking...' : `Planning step ${step}...`);

      const turn = await planAgentTurn({
        userPrompt: prompt,
        history: state.history.slice(0, -1),
        snapshot: state.snapshot,
        actionResults: lastActionResults,
        settings: state.settings,
      });

      if (state.aborted) break;

      const stats = summarizeSnapshotStats(state.snapshot);
      appendAssistantMessage(turn.message, stats, turn.keyIndexUsed);
      state.history.push({ role: 'assistant', content: turn.message });

      if (!turn.actions || turn.actions.length === 0) {
        break;
      }

      lastActionResults = [];
      let userRejectedAny = false;

      for (const prepared of turn.actions) {
        if (state.aborted) break;

        if (prepared.blocked) {
          appendErrorMessage(`Blocked unsafe action (${prepared.summary}): ${prepared.blockReason}`);
          lastActionResults.push({
            ok: false,
            summary: prepared.summary,
            error: prepared.blockReason,
          });
          continue;
        }

        if (!prepared.requiresApproval) {
          setAgentBusy(true, `Running low-risk: ${prepared.summary}`);
          const execRes = await executeApprovedAction(prepared.action);
          appendSystemMessage(
            execRes?.ok
              ? `Auto-ran (low risk): ${prepared.summary}`
              : `Auto-run failed: ${execRes?.error || prepared.summary}`
          );
          lastActionResults.push({
            ok: Boolean(execRes?.ok),
            summary: prepared.summary,
            detail: execRes?.detail || '',
            error: execRes?.error || '',
          });
          continue;
        }

        setAgentBusy(true, 'Waiting for your approval...');
        const decision = await requestHumanApprovalCard(prepared);
        lastActionResults.push(decision);
        if (!decision.approved) {
          userRejectedAny = true;
          break;
        }
      }

      if (state.aborted || userRejectedAny || turn.done) {
        break;
      }

      // Allow DOM/navigation to settle before reading updated screen context
      setAgentBusy(true, 'Observing updated page...');
      await new Promise((r) => setTimeout(r, 650));
      await syncContext();
    }
  } catch (err) {
    if (state.history[state.history.length - 1]?.role === 'user') {
      state.history.pop();
    }
    appendErrorMessage(err?.message || 'Unexpected error while running Sahayak.');
  } finally {
    setAgentBusy(false);
  }
}

function wireEvents() {
  els.refreshContextBtn.addEventListener('click', () => {
    syncContext();
  });

  els.inspectBtn.addEventListener('click', async () => {
    await syncContext();
    els.inspectorDrawer.classList.remove('hidden');
  });

  els.settingsBtn.addEventListener('click', () => {
    applySettingsToUI();
    els.settingsDrawer.classList.remove('hidden');
  });

  document.querySelectorAll('.close-drawer').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-close');
      if (targetId) document.getElementById(targetId)?.classList.add('hidden');
    });
  });

  els.contextScopeSelect.addEventListener('change', async () => {
    await saveSettings({ ...state.settings, contextScope: els.contextScopeSelect.value });
  });

  els.providerSelect.addEventListener('change', () => {
    const provider = els.providerSelect.value;
    const preset = PROVIDER_DEFAULTS[provider] || PROVIDER_DEFAULTS[PROVIDERS.OFFLINE];
    els.modelInput.value = preset.model;
    els.baseUrlInput.value = preset.baseUrl;
    els.apiKeyGroup.classList.toggle('hidden', !preset.requiresKey);
    els.baseUrlGroup.classList.toggle('hidden', provider === PROVIDERS.OFFLINE);
  });

  els.settingsForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const apiKeys = [
      els.apiKeyInput1.value.trim(),
      els.apiKeyInput2.value.trim(),
      els.apiKeyInput3.value.trim(),
    ];
    await saveSettings({
      ...state.settings,
      provider: els.providerSelect.value,
      apiKey: apiKeys[0] || '',
      apiKeys,
      model: els.modelInput.value.trim(),
      baseUrl: els.baseUrlInput.value.trim(),
      userProfile: els.userProfileInput.value.trim(),
      approvalMode: els.approvalModeSelect.value,
      maxSteps: Number(els.maxStepsInput.value || 8),
    });
    els.settingsSavedMsg.classList.remove('hidden');
    setTimeout(() => els.settingsSavedMsg.classList.add('hidden'), 1800);
  });

  els.clearChatBtn.addEventListener('click', () => {
    state.history = [];
    els.chatStream.innerHTML = '';
    appendSystemMessage('Conversation cleared. Ready on the current page.');
  });

  els.stopAgentBtn.addEventListener('click', () => {
    state.aborted = true;
    for (const rejectFn of Array.from(state.pendingRejectCallbacks)) {
      rejectFn('Stopped by user');
    }
    setAgentBusy(false);
    appendSystemMessage('Agent stopped by user.');
  });

  document.querySelectorAll('.chip-btn').forEach((chip) => {
    chip.addEventListener('click', () => {
      const prompt = chip.getAttribute('data-prompt');
      if (prompt) handlePromptSubmit(prompt);
    });
  });

  els.sendBtn.addEventListener('click', () => {
    const value = els.promptInput.value;
    els.promptInput.value = '';
    els.promptInput.style.height = 'auto';
    handlePromptSubmit(value);
  });

  els.promptInput.addEventListener('input', () => {
    els.promptInput.style.height = 'auto';
    els.promptInput.style.height = `${Math.min(els.promptInput.scrollHeight, 110)}px`;
  });

  els.promptInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      els.sendBtn.click();
    }
  });

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === MSG.TAB_UPDATED_NOTICE && !state.running) {
      syncContext();
    }
  });
}

async function init() {
  await loadSettings();
  wireEvents();
  await syncContext();
}

init();
