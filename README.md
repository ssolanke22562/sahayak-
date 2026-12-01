# Sahayak — Personal AI Browser Agent (Chrome Side Panel)

**Sahayak** is a Manifest V3 Chrome side-panel AI browser agent that:
- **Summarizes web pages** into structured headings and key takeaways
- **Reads on-screen context** (distinguishing visible viewport content, highlighted text selections, and full-page structure)
- **Answers grounded queries** directly from what is open in your active tab
- **Executes browser tasks with Human-in-the-Loop (HITL) approval** — proposing actions with risk levels, live on-page element highlighting, editable parameters, and explicit Approve / Reject controls

## Features

- **Zero-Build Chrome Extension (MV3)**: Load directly in Chrome with no bundler or external runtime dependencies.
- **Built-in Local Mode + Bring-Your-Own-LLM**:
  - Works out of the box with **Built-in Local Mode** (extractive summarization, grounded Q&A, and natural-language browser commands like `scroll down`, `click <button>`, `search for <term>`, `go to <url>`).
  - Supports **Google Gemini**, **OpenAI / Compatible APIs**, **Anthropic Claude**, and **Ollama (Local LLM)** in Settings.
- **Human-in-the-Loop Safety**:
  - Every action (`click`, `type`, `select`, `navigate`, `open_tab`, `press_key`, `scroll`, `highlight`, `wait`) is validated and classified (`low`, `medium`, `high` risk).
  - Sensitive targets (password fields, checkout/pay/delete/submit actions) are flagged **HIGH RISK**.
  - Unsafe URL schemes (`javascript:`, `data:`) are blocked automatically, and password values are redacted before DOM context leaves the page.
  - **Preview on Page** highlights the exact target element (`[e1]`, `[e2]`, ...) on the live webpage before you click **Approve & Run**.
- **On-Screen Context Inspector**: Inspect exactly what visible text, selection, and interactive controls Sahayak sees, and choose between *Viewport + Full Page*, *Visible Viewport Only*, or *Full Page*.

## Installation in Chrome

1. Open `chrome://extensions` in Google Chrome (or any Chromium-based browser).
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select this folder (`sahayak`).
4. Pin **Sahayak — AI Browser Agent** to your toolbar and click its icon to open the Side Panel.

## Running Tests

```bash
node --test tests/*.test.js
```

## Project Structure

- [manifest.json](manifest.json) — Chrome Extension Manifest V3 configuration
- [background/service-worker.js](background/service-worker.js) — Side-panel behavior, tab context routing, and safe navigation handling
- [content/dom-agent.js](content/dom-agent.js) — On-screen viewport/DOM reader, visual element highlighter, and action executor
- [sidepanel/index.html](sidepanel/index.html), [sidepanel/styles.css](sidepanel/styles.css), [sidepanel/app.js](sidepanel/app.js) — Side-panel UI, Context Inspector, Settings, and interactive HITL approval cards
- [shared/hitl-policy.js](shared/hitl-policy.js) — Action validation, risk classification, and HITL approval rules
- [shared/context-formatter.js](shared/context-formatter.js) — Prompt context formatting and snapshot statistics
- [shared/offline-fallback.js](shared/offline-fallback.js) — Built-in local summarization, Q&A, and browser command parser
- [shared/ai-client.js](shared/ai-client.js) — Multi-provider AI adapter (Local, Gemini, OpenAI, Anthropic, Ollama)
- [shared/agent-engine.js](shared/agent-engine.js) — Planning turn orchestrator attaching HITL metadata
- [tests/](tests) — Node built-in unit test suite
