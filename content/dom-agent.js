/**
 * Sahayak Content Script — On-Screen DOM Context Reader & Action Executor.
 * Must remain classic-script compatible (no ES module import/export) so Chrome
 * can inject it both declaratively and programmatically via chrome.scripting.
 */
(() => {
  if (window.__SAHAYAK_DOM_AGENT_INSTALLED__) {
    return;
  }
  window.__SAHAYAK_DOM_AGENT_INSTALLED__ = true;

  const OVERLAY_ID = 'sahayak-highlight-overlay';
  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE', 'IFRAME']);
  const INTERACTIVE_SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[role="combobox"]',
    '[role="menuitem"]',
    '[role="tab"]',
    '[contenteditable="true"]',
  ].join(',');

  function isElementVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    if (el.id === OVERLAY_ID || el.closest(`#${OVERLAY_ID}`)) return false;
    const style = window.getComputedStyle(el);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      parseFloat(style.opacity || '1') === 0
    ) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function isRectInViewport(rect) {
    if (!rect) return false;
    const vw = window.innerWidth || document.documentElement.clientWidth;
    const vh = window.innerHeight || document.documentElement.clientHeight;
    return (
      rect.bottom > 0 &&
      rect.right > 0 &&
      rect.top < vh &&
      rect.left < vw
    );
  }

  function cleanText(str) {
    return String(str || '').replace(/\s+/g, ' ').trim();
  }

  function resolveAccessibleLabel(el) {
    const ariaLabel = cleanText(el.getAttribute('aria-label'));
    if (ariaLabel) return ariaLabel;

    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => cleanText(document.getElementById(id)?.innerText))
        .filter(Boolean);
      if (parts.length > 0) return parts.join(' ');
    }

    if (el.id) {
      try {
        const escapedId = CSS.escape(el.id);
        const labelEl = document.querySelector(`label[for="${escapedId}"]`);
        if (labelEl) {
          const text = cleanText(labelEl.innerText);
          if (text) return text;
        }
      } catch {
        // Ignore invalid CSS escape edge cases
      }
    }

    const parentLabel = el.closest('label');
    if (parentLabel) {
      const clone = parentLabel.cloneNode(true);
      clone.querySelectorAll('input, select, textarea').forEach((child) => child.remove());
      const text = cleanText(clone.textContent);
      if (text) return text;
    }

    const placeholder = cleanText(el.getAttribute('placeholder'));
    if (placeholder) return placeholder;

    const title = cleanText(el.getAttribute('title'));
    if (title) return title;

    const inner = cleanText(el.innerText || el.textContent);
    if (inner) return inner.slice(0, 120);

    const imgAlt = cleanText(el.querySelector('img[alt]')?.getAttribute('alt'));
    if (imgAlt) return imgAlt;

    return cleanText(el.getAttribute('name'));
  }

  function extractTextBlocks() {
    const root =
      document.querySelector('main, article, [role="main"]') ||
      document.body ||
      document.documentElement;
    if (!root) {
      return { pageText: '', visibleText: '' };
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
        if (!isElementVisible(parent)) return NodeFilter.FILTER_REJECT;
        const val = cleanText(node.nodeValue);
        if (!val) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const pageChunks = [];
    const visibleChunks = [];
    let pageLen = 0;
    let visibleLen = 0;
    let current;

    while ((current = walker.nextNode())) {
      const text = cleanText(current.nodeValue);
      if (!text) continue;

      if (pageLen < 24000) {
        pageChunks.push(text);
        pageLen += text.length + 1;
      }

      const parentRect = current.parentElement.getBoundingClientRect();
      if (visibleLen < 8000 && isRectInViewport(parentRect)) {
        visibleChunks.push(text);
        visibleLen += text.length + 1;
      }
    }

    return {
      pageText: pageChunks.join(' '),
      visibleText: visibleChunks.join(' '),
    };
  }

  function extractHeadings() {
    const headings = [];
    const nodes = document.querySelectorAll('h1, h2, h3, h4');
    for (const node of nodes) {
      if (!isElementVisible(node)) continue;
      const text = cleanText(node.innerText);
      if (!text) continue;
      headings.push({
        level: Number(node.tagName.slice(1)) || 2,
        text: text.slice(0, 160),
        inViewport: isRectInViewport(node.getBoundingClientRect()),
      });
      if (headings.length >= 40) break;
    }
    return headings;
  }

  function extractTables() {
    const tables = [];
    const tableNodes = document.querySelectorAll('table');
    for (const table of tableNodes) {
      if (!isElementVisible(table)) continue;
      const headerCells = Array.from(table.querySelectorAll('thead th, tr:first-child th'));
      const headers = headerCells.map((c) => cleanText(c.innerText).slice(0, 60)).filter(Boolean);
      const bodyRows = Array.from(table.querySelectorAll('tbody tr, tr')).slice(headers.length ? 0 : 0, 20);
      const rows = [];
      for (const tr of bodyRows) {
        const tds = Array.from(tr.querySelectorAll('td'));
        if (tds.length === 0) continue;
        const rowVals = tds.map((td) => cleanText(td.innerText).slice(0, 80));
        if (rowVals.some(Boolean)) rows.push(rowVals);
        if (rows.length >= 15) break;
      }
      if (headers.length > 0 || rows.length > 0) {
        tables.push({
          headers,
          rows,
          inViewport: isRectInViewport(table.getBoundingClientRect()),
        });
      }
      if (tables.length >= 6) break;
    }
    return tables;
  }

  function collectInteractiveElements() {
    // Clear previous markers
    document.querySelectorAll('[data-sahayak-id]').forEach((el) => {
      el.removeAttribute('data-sahayak-id');
    });

    const candidates = Array.from(document.querySelectorAll(INTERACTIVE_SELECTOR))
      .filter((el) => isElementVisible(el))
      .map((el) => {
        const rect = el.getBoundingClientRect();
        return { el, inViewport: isRectInViewport(rect) };
      });

    // Prioritize on-screen elements first so [e1..eN] represent immediate viewport targets
    candidates.sort((a, b) => Number(b.inViewport) - Number(a.inViewport));

    const results = [];
    const maxElements = 140;

    for (let i = 0; i < Math.min(candidates.length, maxElements); i++) {
      const { el, inViewport } = candidates[i];
      const id = `e${i + 1}`;
      el.setAttribute('data-sahayak-id', id);

      const tag = el.tagName.toLowerCase();
      const inputType = tag === 'input' ? (el.getAttribute('type') || 'text').toLowerCase() : '';
      const isPassword = inputType === 'password';

      let value = '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        if (isPassword) {
          value = el.value ? '[REDACTED]' : '';
        } else if (tag === 'select') {
          value = el.options?.[el.selectedIndex]?.text || el.value || '';
        } else {
          value = String(el.value || '').slice(0, 120);
        }
      } else if (el.isContentEditable) {
        value = cleanText(el.innerText).slice(0, 120);
      }

      results.push({
        id,
        tag,
        role: el.getAttribute('role') || '',
        inputType,
        label: resolveAccessibleLabel(el),
        text: cleanText(el.innerText || el.textContent).slice(0, 100),
        ariaLabel: cleanText(el.getAttribute('aria-label')),
        placeholder: cleanText(el.getAttribute('placeholder')),
        name: cleanText(el.getAttribute('name')),
        href: tag === 'a' ? el.href || '' : '',
        value,
        disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
        checked: Boolean(el.checked),
        focused: document.activeElement === el,
        inViewport,
      });
    }

    return results;
  }

  function captureDOMContext() {
    const scrollHeight = Math.max(
      document.documentElement?.scrollHeight || 0,
      document.body?.scrollHeight || 0,
      window.innerHeight || 1
    );
    const maxScroll = Math.max(scrollHeight - window.innerHeight, 1);
    const scrollPercent = Math.min(100, Math.max(0, Math.round((window.scrollY / maxScroll) * 100)));

    const { pageText, visibleText } = extractTextBlocks();
    const headings = extractHeadings();
    const tables = extractTables();
    const elements = collectInteractiveElements();
    const selection = cleanText(window.getSelection()?.toString() || '');

    return {
      url: window.location.href,
      title: document.title || '',
      lang: document.documentElement?.lang || '',
      capturedAt: Date.now(),
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        scrollX: Math.round(window.scrollX),
        scrollY: Math.round(window.scrollY),
        scrollHeight: Math.round(scrollHeight),
        scrollPercent,
      },
      selection,
      headings,
      tables,
      visibleText,
      pageText,
      elements,
    };
  }

  function clearHighlights() {
    const existing = document.getElementById(OVERLAY_ID);
    if (existing) existing.remove();
  }

  function highlightElement(targetId, labelText = '', scrollIntoView = true) {
    clearHighlights();
    if (!targetId) return { ok: false, error: 'Missing targetId' };

    const el = document.querySelector(`[data-sahayak-id="${CSS.escape(targetId)}"]`);
    if (!el) {
      return { ok: false, error: `Element [${targetId}] is no longer on the page.` };
    }

    if (scrollIntoView) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }

    const rect = el.getBoundingClientRect();
    const overlay = document.createElement('div');
    overlay.id = OVERLAY_ID;
    Object.assign(overlay.style, {
      position: 'fixed',
      left: `${Math.max(0, rect.left - 4)}px`,
      top: `${Math.max(0, rect.top - 4)}px`,
      width: `${Math.max(12, rect.width + 8)}px`,
      height: `${Math.max(12, rect.height + 8)}px`,
      border: '2.5px solid #4f46e5',
      borderRadius: '8px',
      boxShadow: '0 0 0 4px rgba(79, 70, 229, 0.22), 0 8px 24px rgba(15, 23, 42, 0.25)',
      backgroundColor: 'rgba(79, 70, 229, 0.08)',
      pointerEvents: 'none',
      zIndex: '2147483647',
      transition: 'all 180ms ease-out',
    });

    const badge = document.createElement('div');
    badge.textContent = labelText || `Sahayak [${targetId}]`;
    Object.assign(badge.style, {
      position: 'absolute',
      top: rect.top > 32 ? '-26px' : `${rect.height + 10}px`,
      left: '0px',
      background: '#4f46e5',
      color: '#ffffff',
      fontSize: '11px',
      fontWeight: '600',
      fontFamily: 'system-ui, -apple-system, sans-serif',
      padding: '3px 8px',
      borderRadius: '6px',
      whiteSpace: 'nowrap',
      boxShadow: '0 2px 8px rgba(0,0,0,0.25)',
    });

    overlay.appendChild(badge);
    document.documentElement.appendChild(overlay);
    return { ok: true };
  }

  function setNativeValue(el, value) {
    const proto =
      el instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : el instanceof HTMLInputElement
          ? HTMLInputElement.prototype
          : null;
    const descriptor = proto ? Object.getOwnPropertyDescriptor(proto, 'value') : null;
    if (descriptor && typeof descriptor.set === 'function') {
      descriptor.set.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  async function executeDOMAction(action) {
    clearHighlights();
    if (!action || !action.type) {
      return { ok: false, error: 'Missing action payload.' };
    }

    if (action.type === 'wait') {
      const ms = Math.min(Math.max(Number(action.ms ?? 800), 0), 15000);
      await new Promise((resolve) => setTimeout(resolve, ms));
      return { ok: true, detail: `Waited ${ms}ms` };
    }

    if (action.type === 'scroll') {
      const amount = Number(action.amount || 500);
      const dir = String(action.direction || 'down').toLowerCase();
      if (dir === 'top') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      } else if (dir === 'bottom') {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
      } else if (dir === 'up') {
        window.scrollBy({ top: -Math.abs(amount), behavior: 'smooth' });
      } else {
        window.scrollBy({ top: Math.abs(amount), behavior: 'smooth' });
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
      return { ok: true, detail: `Scrolled ${dir}` };
    }

    if (action.type === 'highlight') {
      return highlightElement(action.targetId, action.description || `Highlighted [${action.targetId}]`, true);
    }

    const el = action.targetId
      ? document.querySelector(`[data-sahayak-id="${CSS.escape(action.targetId)}"]`)
      : document.activeElement;

    if (!el) {
      return {
        ok: false,
        error: `Target element [${action.targetId}] not found. Refresh page context and try again.`,
      };
    }

    if (typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
    highlightElement(action.targetId, `Running: ${action.type}`, false);
    await new Promise((resolve) => setTimeout(resolve, 180));

    try {
      if (action.type === 'click') {
        if (el.disabled) {
          clearHighlights();
          return { ok: false, error: `Element [${action.targetId}] is disabled.` };
        }
        el.focus?.();
        el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
        el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
        el.click();
        setTimeout(clearHighlights, 900);
        return { ok: true, detail: `Clicked [${action.targetId}]` };
      }

      if (action.type === 'type') {
        el.focus?.();
        if (el.isContentEditable) {
          el.textContent = String(action.value ?? '');
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: String(action.value ?? '') }));
        } else {
          setNativeValue(el, String(action.value ?? ''));
        }
        setTimeout(clearHighlights, 900);
        return { ok: true, detail: `Typed into [${action.targetId}]` };
      }

      if (action.type === 'select') {
        if (el.tagName.toLowerCase() !== 'select') {
          clearHighlights();
          return { ok: false, error: `Element [${action.targetId}] is not a <select> dropdown.` };
        }
        const targetVal = String(action.value ?? '').trim().toLowerCase();
        const option = Array.from(el.options).find(
          (opt) =>
            opt.value.toLowerCase() === targetVal ||
            cleanText(opt.textContent).toLowerCase() === targetVal
        );
        if (!option) {
          clearHighlights();
          return { ok: false, error: `Option "${action.value}" not found in [${action.targetId}].` };
        }
        el.value = option.value;
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        setTimeout(clearHighlights, 900);
        return { ok: true, detail: `Selected "${option.textContent.trim()}"` };
      }

      if (action.type === 'press_key') {
        const key = action.key || 'Enter';
        el.focus?.();
        const opts = { key, code: key, bubbles: true, cancelable: true };
        el.dispatchEvent(new KeyboardEvent('keydown', opts));
        el.dispatchEvent(new KeyboardEvent('keypress', opts));
        el.dispatchEvent(new KeyboardEvent('keyup', opts));

        if (key === 'Enter' && el.form) {
          if (typeof el.form.requestSubmit === 'function') {
            el.form.requestSubmit();
          } else {
            el.form.submit();
          }
        }
        setTimeout(clearHighlights, 900);
        return { ok: true, detail: `Pressed "${key}"` };
      }

      clearHighlights();
      return { ok: false, error: `Unsupported DOM action "${action.type}".` };
    } catch (err) {
      clearHighlights();
      return { ok: false, error: err?.message || 'DOM action failed.' };
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || !message.type) return false;

    if (message.type === 'SAHAYAK_CAPTURE_DOM') {
      try {
        sendResponse({ ok: true, snapshot: captureDOMContext() });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || 'Failed to capture page context.' });
      }
      return false;
    }

    if (message.type === 'SAHAYAK_HIGHLIGHT_ELEMENT') {
      sendResponse(highlightElement(message.targetId, message.label, message.scrollIntoView !== false));
      return false;
    }

    if (message.type === 'SAHAYAK_CLEAR_HIGHLIGHTS') {
      clearHighlights();
      sendResponse({ ok: true });
      return false;
    }

    if (message.type === 'SAHAYAK_EXECUTE_ACTION') {
      executeDOMAction(message.action).then(sendResponse);
      return true; // async response
    }

    return false;
  });
})();
