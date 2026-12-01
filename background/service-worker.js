/**
 * Sahayak Background Service Worker (Manifest V3).
 * Configures side-panel behavior, routes messages between Side Panel and active tabs,
 * ensures content script injection, and handles approved tab navigation actions.
 */

import { MSG } from '../shared/constants.js';
import { validateAction } from '../shared/hitl-policy.js';

function configureSidePanel() {
  if (chrome.sidePanel?.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  }
}

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanel();
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanel();
});

configureSidePanel();

function isRestrictedUrl(url = '') {
  return (
    !url ||
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('https://chromewebstore.google.com') ||
    url.startsWith('https://chrome.google.com/webstore')
  );
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tabs[0] || null;
}

async function sendToTabWithInjection(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/dom-agent.js'],
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

async function handleGetActiveContext() {
  const tab = await getActiveTab();
  if (!tab) {
    return { ok: false, error: 'No active browser tab found.' };
  }
  if (isRestrictedUrl(tab.url)) {
    return {
      ok: false,
      restricted: true,
      tab: { id: tab.id, url: tab.url, title: tab.title },
      error: `Chrome restricts extensions from reading "${tab.url || 'internal pages'}". Switch to a standard website (http/https) to inspect on-screen context.`,
    };
  }

  try {
    const res = await sendToTabWithInjection(tab.id, { type: MSG.CAPTURE_DOM });
    if (!res?.ok) {
      return { ok: false, error: res?.error || 'Could not capture page context.' };
    }
    return {
      ok: true,
      tab: { id: tab.id, url: tab.url, title: tab.title, favIconUrl: tab.favIconUrl || '' },
      snapshot: res.snapshot,
    };
  } catch (err) {
    return {
      ok: false,
      error: err?.message || 'Unable to connect to the active tab. Try reloading the page.',
    };
  }
}

async function handleExecuteAction(message) {
  const action = message.action;
  const validation = validateAction(action);
  if (!validation.valid) {
    return { ok: false, error: validation.error };
  }

  if (action.type === 'open_tab') {
    const created = await chrome.tabs.create({ url: action.url, active: true });
    return { ok: true, detail: `Opened new tab (${created.url || action.url})` };
  }

  const tab = message.tabId ? await chrome.tabs.get(message.tabId).catch(() => null) : await getActiveTab();
  if (!tab) {
    return { ok: false, error: 'Target tab is no longer available.' };
  }

  if (action.type === 'navigate') {
    await chrome.tabs.update(tab.id, { url: action.url });
    return { ok: true, detail: `Navigated to ${action.url}` };
  }

  if (isRestrictedUrl(tab.url)) {
    return { ok: false, error: 'Cannot run page actions on a restricted browser page.' };
  }

  try {
    return await sendToTabWithInjection(tab.id, {
      type: MSG.EXECUTE_ACTION,
      action,
    });
  } catch (err) {
    return { ok: false, error: err?.message || 'Failed to execute action on tab.' };
  }
}

async function handleHighlightAction(message) {
  const tab = message.tabId ? await chrome.tabs.get(message.tabId).catch(() => null) : await getActiveTab();
  if (!tab || isRestrictedUrl(tab.url)) {
    return { ok: false };
  }
  try {
    return await sendToTabWithInjection(tab.id, {
      type: message.type,
      targetId: message.targetId,
      label: message.label,
      scrollIntoView: message.scrollIntoView,
    });
  } catch {
    return { ok: false };
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || !message.type) return false;

  if (message.type === MSG.GET_ACTIVE_CONTEXT) {
    handleGetActiveContext().then(sendResponse);
    return true;
  }

  if (message.type === MSG.EXECUTE_ACTION) {
    handleExecuteAction(message).then(sendResponse);
    return true;
  }

  if (message.type === MSG.HIGHLIGHT_ELEMENT || message.type === MSG.CLEAR_HIGHLIGHTS) {
    handleHighlightAction(message).then(sendResponse);
    return true;
  }

  return false;
});

function notifySidePanelTabChange(tabInfo) {
  chrome.runtime.sendMessage({ type: MSG.TAB_UPDATED_NOTICE, tab: tabInfo }).catch(() => {
    // Side panel might not be open; ignore.
  });
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab) {
    notifySidePanelTabChange({ id: tab.id, url: tab.url, title: tab.title });
  }
});

chrome.tabs.onUpdated.addListener((_tabId, changeInfo, tab) => {
  if (tab.active && changeInfo.status === 'complete') {
    notifySidePanelTabChange({ id: tab.id, url: tab.url, title: tab.title });
  }
});
