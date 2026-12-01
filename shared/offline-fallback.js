/**
 * Deterministic Built-in Local / Offline Engine for Sahayak.
 * Provides extractive page summarization, on-screen grounded Q&A,
 * and natural-language browser command parsing without requiring an external API key.
 */

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
  'by', 'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'could', 'should', 'can', 'may', 'might', 'this',
  'that', 'these', 'those', 'it', 'its', 'as', 'if', 'then', 'than', 'so', 'not', 'no',
  'what', 'which', 'who', 'whom', 'when', 'where', 'why', 'how', 'about', 'into', 'over',
  'you', 'your', 'we', 'our', 'they', 'their', 'me', 'my', 'page', 'screen', 'explain',
]);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOP_WORDS.has(w));
}

function splitSentences(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 25 && s.length <= 420);
}

function scoreSentences(text, extraBoostTerms = []) {
  const sentences = splitSentences(text);
  if (sentences.length === 0) return [];

  const freq = new Map();
  for (const s of sentences) {
    for (const tok of tokenize(s)) {
      freq.set(tok, (freq.get(tok) || 0) + 1);
    }
  }
  for (const term of extraBoostTerms) {
    freq.set(term, (freq.get(term) || 0) + 5);
  }

  return sentences
    .map((sentence, idx) => {
      const tokens = tokenize(sentence);
      if (tokens.length === 0) return { sentence, idx, score: 0 };
      const sumFreq = tokens.reduce((acc, t) => acc + (freq.get(t) || 0), 0);
      const lengthNorm = Math.sqrt(tokens.length);
      const positionBonus = idx < 3 ? 1.25 : 1.0;
      return {
        sentence,
        idx,
        score: (sumFreq / lengthNorm) * positionBonus,
      };
    })
    .sort((a, b) => b.score - a.score);
}

function findBestElement(elements, query) {
  if (!Array.isArray(elements) || elements.length === 0 || !query) return null;
  const q = query.trim().toLowerCase();
  const qTokens = tokenize(q);

  let best = null;
  let bestScore = 0;

  for (const el of elements) {
    const haystack = [el.label, el.text, el.ariaLabel, el.placeholder, el.name, el.id]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();

    if (!haystack) continue;

    let score = 0;
    if (haystack === q) score += 100;
    else if (haystack.includes(q)) score += 60;

    for (const tok of qTokens) {
      if (haystack.includes(tok)) score += 15;
    }

    if (el.inViewport) score += 5;
    if (el.disabled) score -= 20;

    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return bestScore >= 15 ? best : null;
}

function findInputElement(elements, fieldHint = '') {
  const inputs = (elements || []).filter((el) =>
    ['input', 'textarea', 'select'].includes(el.tag) || el.role === 'textbox' || el.role === 'searchbox'
  );
  if (inputs.length === 0) return null;
  if (!fieldHint) {
    // Prefer focused or search input
    return (
      inputs.find((el) => el.focused) ||
      inputs.find((el) => /search|query|find|ask/i.test(`${el.label} ${el.placeholder} ${el.name} ${el.inputType}`)) ||
      inputs.find((el) => el.inViewport) ||
      inputs[0]
    );
  }
  return findBestElement(inputs, fieldHint) || findBestElement(elements, fieldHint);
}

function normalizeUrlCandidate(raw) {
  const trimmed = raw.trim().replace(/[.,;!?]+$/, '');
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

/**
 * Attempts to parse explicit browser task instructions into HITL-ready actions.
 * @param {string} prompt
 * @param {object} snapshot
 * @returns {Array<object>}
 */
export function parseLocalBrowserCommand(prompt, snapshot) {
  const text = String(prompt || '').trim();
  const lower = text.toLowerCase();
  const elements = snapshot?.elements || [];

  // Scroll commands
  if (/^(please\s+)?scroll\s+(down|up|to\s+top|to\s+bottom|top|bottom)/i.test(lower)) {
    const dirMatch = lower.match(/(down|up|top|bottom)/);
    const direction = dirMatch ? dirMatch[1] : 'down';
    return [
      {
        type: 'scroll',
        direction,
        amount: 600,
        description: `Scroll ${direction}`,
      },
    ];
  }

  // Navigate / open URL
  const navMatch = text.match(/^(?:please\s+)?(?:go to|navigate to|open(?:\s+new)?\s+tab(?:\s+at)?|open)\s+([^\s]+)$/i);
  if (navMatch) {
    const url = normalizeUrlCandidate(navMatch[1]);
    if (url) {
      const isNewTab = /\btab\b/i.test(text);
      return [
        {
          type: isNewTab ? 'open_tab' : 'navigate',
          url,
          description: isNewTab ? `Open ${url} in a new tab` : `Navigate to ${url}`,
        },
      ];
    }
  }

  // Type / Fill / Search commands
  const typeIntoMatch = text.match(/^(?:please\s+)?(?:type|enter|write)\s+["']?(.+?)["']?\s+(?:into|in|on)\s+(?:the\s+)?["']?(.+?)["']?$/i);
  if (typeIntoMatch) {
    const value = typeIntoMatch[1];
    const targetHint = typeIntoMatch[2];
    const el = findInputElement(elements, targetHint);
    if (el) {
      return [
        {
          type: 'type',
          targetId: el.id,
          value,
          description: `Type "${value}" into ${el.label || el.placeholder || el.id}`,
        },
      ];
    }
  }

  const fillWithMatch = text.match(/^(?:please\s+)?fill\s+(?:in\s+)?(?:the\s+)?["']?(.+?)["']?\s+with\s+["']?(.+?)["']?$/i);
  if (fillWithMatch) {
    const targetHint = fillWithMatch[1];
    const value = fillWithMatch[2];
    const el = findInputElement(elements, targetHint);
    if (el) {
      return [
        {
          type: 'type',
          targetId: el.id,
          value,
          description: `Fill ${el.label || el.placeholder || el.id} with "${value}"`,
        },
      ];
    }
  }

  const searchMatch = text.match(/^(?:please\s+)?search(?:\s+for)?\s+["']?(.+?)["']?$/i);
  if (searchMatch) {
    const query = searchMatch[1];
    const el = findInputElement(elements, 'search');
    if (el) {
      return [
        {
          type: 'type',
          targetId: el.id,
          value: query,
          description: `Enter "${query}" into search field`,
        },
        {
          type: 'press_key',
          targetId: el.id,
          key: 'Enter',
          description: 'Submit search with Enter',
        },
      ];
    }
  }

  // Select dropdown option
  const selectMatch = text.match(/^(?:please\s+)?select\s+["']?(.+?)["']?\s+(?:in|from)\s+(?:the\s+)?["']?(.+?)["']?$/i);
  if (selectMatch) {
    const value = selectMatch[1];
    const targetHint = selectMatch[2];
    const el = findBestElement(elements.filter((e) => e.tag === 'select'), targetHint) || findBestElement(elements, targetHint);
    if (el) {
      return [
        {
          type: 'select',
          targetId: el.id,
          value,
          description: `Select "${value}" in ${el.label || el.id}`,
        },
      ];
    }
  }

  // Highlight element
  const highlightMatch = text.match(/^(?:please\s+)?highlight\s+(?:the\s+)?["']?(.+?)["']?$/i);
  if (highlightMatch) {
    const el = findBestElement(elements, highlightMatch[1]);
    if (el) {
      return [
        {
          type: 'highlight',
          targetId: el.id,
          description: `Highlight "${el.label || el.text || el.id}"`,
        },
      ];
    }
  }

  // Click element
  const clickMatch = text.match(/^(?:please\s+)?click(?:\s+on)?\s+(?:the\s+)?["']?(.+?)["']?$/i);
  if (clickMatch) {
    const el = findBestElement(elements, clickMatch[1]);
    if (el) {
      return [
        {
          type: 'click',
          targetId: el.id,
          description: `Click "${el.label || el.text || el.id}"`,
        },
      ];
    }
  }

  return [];
}

/**
 * Generates a structured local response when using Built-in Local Mode.
 * @param {string} userPrompt
 * @param {object|null} snapshot
 * @returns {{ thought: string, message: string, proposed_actions: Array<object>, done: boolean }}
 */
export function runOfflineAssistant(userPrompt, snapshot) {
  const prompt = String(userPrompt || '').trim();
  const lower = prompt.toLowerCase();

  if (!snapshot) {
    return {
      thought: 'No active tab snapshot available.',
      message:
        'I cannot read the current tab yet. Try refreshing the page or switching to an `http://` or `https://` tab (Chrome restricts extensions on `chrome://` and Web Store pages).',
      proposed_actions: [],
      done: true,
    };
  }

  // 1. Check if the user asked for an interactive browser task
  const parsedActions = parseLocalBrowserCommand(prompt, snapshot);
  if (parsedActions.length > 0) {
    return {
      thought: `Matched local browser command into ${parsedActions.length} action(s).`,
      message:
        parsedActions.length === 1
          ? `I prepared the following browser action for your approval:`
          : `I prepared ${parsedActions.length} browser actions for your step-by-step approval:`,
      proposed_actions: parsedActions,
      done: false,
    };
  }

  // 2. Extract tables on screen into Markdown table format
  if (/\b(table|csv|extract|compare)\b/i.test(lower) && Array.isArray(snapshot.tables) && snapshot.tables.length > 0) {
    const mdTables = snapshot.tables.slice(0, 3).map((t, idx) => {
      const cols = t.headers?.length ? t.headers : (t.rows?.[0] || []).map((_, c) => `Col ${c + 1}`);
      const sep = cols.map(() => '---');
      const rows = (t.rows || []).slice(0, 15).map((r) => `| ${cols.map((_, ci) => String(r[ci] || '').replace(/\|/g, '/')).join(' | ')} |`);
      return [`### Extracted Table ${idx + 1}`, `| ${cols.join(' | ')} |`, `| ${sep.join(' | ')} |`, ...rows].join('\n');
    });
    return {
      thought: 'Formatted detected HTML tables into Markdown.',
      message: `${mdTables.join('\n\n')}\n\n*Use **Download CSV** below to save this table.*`,
      proposed_actions: [],
      done: true,
    };
  }

  // 3. Check for interactive elements listing request
  if (/\b(interactive|buttons|links|inputs|elements)\b/i.test(lower) && /\b(list|show|what|find)\b/i.test(lower)) {
    const visibleEls = (snapshot.elements || []).filter((e) => e.inViewport).slice(0, 15);
    const listLines = visibleEls.map(
      (e) => `- **[${e.id}]** \`${e.tag}\` — ${e.label || e.text || e.placeholder || '(unlabeled)'}`
    );
    return {
      thought: 'Listed visible interactive elements.',
      message:
        listLines.length > 0
          ? `### Visible Interactive Elements on Screen\n${listLines.join('\n')}\n\nYou can ask me to interact with any of these (e.g. *"click [e3]"* or *"type hello into search"*).`
          : 'No visible interactive elements were detected in the current viewport.',
      proposed_actions: [],
      done: true,
    };
  }

  // 3. Summarize / Explain visible screen / Key takeaways
  const isSummaryIntent = /\b(summarize|summary|tl;?dr|takeaways|overview|explain\s+(this|the)\s+(page|screen|article)|what('?s| is)\s+on\s+(this\s+)?(page|screen))\b/i.test(lower);
  const focusVisible = /\b(visible|on[- ]screen|viewport|currently\s+showing)\b/i.test(lower);

  if (isSummaryIntent) {
    const sourceText = focusVisible
      ? snapshot.visibleText || snapshot.pageText || ''
      : snapshot.pageText || snapshot.visibleText || '';
    const words = sourceText.split(/\s+/).filter(Boolean).length;
    const readMinutes = Math.max(1, Math.round(words / 200));
    const headingTerms = (snapshot.headings || []).flatMap((h) => tokenize(h.text));
    const topSentences = scoreSentences(sourceText, headingTerms)
      .slice(0, 5)
      .sort((a, b) => a.idx - b.idx);

    const sections = [];
    sections.push(`### ${focusVisible ? 'On-Screen Summary' : 'Page Summary'}: ${snapshot.title || 'Current Tab'}`);
    sections.push(`*Reading scope: ~${words} words (~${readMinutes} min read) · Scroll: ${snapshot.viewport?.scrollPercent ?? 0}%*`);

    if (snapshot.selection) {
      sections.push(`**Selected Text:**\n> ${snapshot.selection.slice(0, 300)}${snapshot.selection.length > 300 ? '...' : ''}`);
    }

    if (Array.isArray(snapshot.headings) && snapshot.headings.length > 0) {
      const topHeadings = snapshot.headings.slice(0, 6).map((h) => `- ${h.text}${h.inViewport ? ' *(on screen)*' : ''}`);
      sections.push(`**Key Sections:**\n${topHeadings.join('\n')}`);
    }

    if (topSentences.length > 0) {
      sections.push(`**Key Takeaways:**\n${topSentences.map((s) => `- ${s.sentence}`).join('\n')}`);
    } else {
      sections.push('Not enough readable prose was found on this page to extract key sentences.');
    }

    sections.push(
      `\n*Running in Built-in Local Mode. Connect Gemini, OpenAI, Claude, or local Ollama in **Settings** for deeper reasoning and multi-step autonomous tasks.*`
    );

    return {
      thought: 'Generated extractive summary using headings and term-frequency scoring.',
      message: sections.join('\n\n'),
      proposed_actions: [],
      done: true,
    };
  }

  // 4. General Q&A grounded in selection + visibleText + pageText
  const queryTerms = tokenize(prompt);
  const candidateText = [
    snapshot.selection ? `Selection: ${snapshot.selection}` : '',
    snapshot.visibleText || '',
    snapshot.pageText || '',
  ]
    .filter(Boolean)
    .join('\n\n');

  const sentences = splitSentences(candidateText);
  const ranked = sentences
    .map((sentence) => {
      const sTokens = new Set(tokenize(sentence));
      let matches = 0;
      for (const qt of queryTerms) {
        if (sTokens.has(qt)) matches += 1;
      }
      const inVisible = snapshot.visibleText && snapshot.visibleText.includes(sentence) ? 0.5 : 0;
      return { sentence, score: matches + inVisible };
    })
    .filter((item) => item.score >= 1)
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  if (ranked.length > 0) {
    return {
      thought: `Found ${ranked.length} matching context excerpt(s) for query.`,
      message: [
        `Based on **${snapshot.title || 'the current page'}**, here is what matches your question:`,
        ranked.map((r) => `- ${r.sentence}`).join('\n'),
        `*Tip: Add an API key (Gemini / OpenAI / Anthropic) or local Ollama URL in **Settings** for full conversational synthesis and multi-step browser automation.*`,
      ].join('\n\n'),
      proposed_actions: [],
      done: true,
    };
  }

  return {
    thought: 'No exact local keyword match found.',
    message: [
      `I read **${snapshot.title || 'the page'}** (${(snapshot.visibleText || '').length} visible chars, ${(snapshot.elements || []).length} interactive elements), but couldn't find an exact keyword match in Built-in Local Mode.`,
      `You can:\n- Try **"Summarize page"** or **"Explain visible screen"**\n- Give a direct browser command like **"scroll down"**, **"click <button>"**, or **"search for <term>"**\n- Connect an AI model in **Settings** for full natural-language Q&A and autonomous multi-step tasks.`,
    ].join('\n\n'),
    proposed_actions: [],
    done: true,
  };
}
