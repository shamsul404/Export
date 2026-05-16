/**
 * Studio Ultimate Content Script v6.0.0 (release: "Multi-format Export")
 *
 * Production-grade response export pipeline for AI Studio and Gemini.
 *
 * Capabilities
 *   - Google Docs export via Drive API (background.js).
 *   - DOCX export rendered fully client-side from a semantic HTML tree
 *     (lib/docx.js + lib/zip.js).
 *   - Markdown export (.md) generated from the same semantic tree, with
 *     proper headings, lists, code fences, tables, blockquotes, links.
 *   - Standalone HTML export (.html) bundled with print-ready styles.
 *   - High-fidelity PNG snapshot export via html2canvas.
 *
 * Architecture
 *   buildSemanticExportRoot(targetEl) is the single source of truth: it runs
 *   all the cleanup, markdown-fallback, formatting normalization, and rich
 *   text classicization passes, then returns a cleaned <div> tree. Every
 *   exporter consumes that tree, so all formats stay in lock-step.
 */

const STUDIO_SELECTORS = {
  MENU_CONTENT: '.mat-mdc-menu-content, .mat-menu-content, [role="menu"]',
  MENU_PANEL: '.mat-mdc-menu-panel, .mat-menu-panel, .cdk-overlay-pane',
  MENU_ITEM: '[role="menuitem"], button, [mat-menu-item]',
  RESPONSE_TEXT: [
    'markdown-viewer',
    'ms-markdown',
    '.model-response-text',
    '.renderer-content',
    '.response-container',
    '.message-content',
    '.conversation-turn',
    '[data-message-author-role="model"]',
    '[data-testid*="response"]'
  ],
  CLEANUP: [
    'button',
    'mat-icon',
    'svg:not(.studio-ultimate-keep)',
    '.turn-footer',
    '.turn-actions',
    '.button-row',
    '.action-bar',
    '.sr-only',
    '.cdk-visually-hidden',
    '.studio-ultimate-btn',
    '.studio-ultimate-toast',
    '[aria-hidden="true"]'
  ].join(',')
};

const PROCESSED_ATTR = 'data-studio-ultimate-processed';
const ACTION_ATTR = 'data-studio-ultimate-action';
const processedMenus = new WeakSet();
let exportInProgress = false;

const ICONS = {
  DOCS: `<svg class="studio-ultimate-keep" viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm1 2.5L17.5 7H15V4.5ZM8 12h8v1.7H8V12Zm0 3.2h8v1.7H8v-1.7Zm0-6.4h5v1.7H8V8.8Z"/></svg>`,
  PNG: `<svg class="studio-ultimate-keep" viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2ZM8.5 11.5l2.4 3 3.1-4 4 5.5H6l2.5-4.5ZM8 8.5A1.5 1.5 0 1 1 8 5.5a1.5 1.5 0 0 1 0 3Z"/></svg>`,
  DOCX: `<svg class="studio-ultimate-keep" viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Zm1 2.5L17.5 7H15V4.5ZM7.4 12h1.5l.7 4 .9-4h1.4l.9 4 .7-4h1.5l-1.3 6h-1.6l-.9-4-.9 4H8.7L7.4 12Z"/></svg>`,
  MARKDOWN: `<svg class="studio-ultimate-keep" viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M3 6h18a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Zm2.4 9.4h1.7v-3.7l1.6 2.1 1.6-2.1v3.7h1.7V8.6h-1.7l-1.6 2.2-1.6-2.2H5.4v6.8Zm10.6 0 2.6-3.1h-1.6V8.6h-2v3.7h-1.6L16 15.4Z"/></svg>`,
  HTML: `<svg class="studio-ultimate-keep" viewBox="0 0 24 24" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M4 3h16l-1.5 17L12 22l-6.5-2L4 3Zm3.7 4 .25 2.7H16l-.2 2H8.15l.25 2.7H15.3l-.3 3.4-3 .9-3-1V14.4H7.2L7.7 18l4.3 1.2 4.3-1.2.6-7H9.7l-.1-1.3H17l.1-1.7H7.7Z"/></svg>`
};

const menuObserver = new MutationObserver((mutations) => {
  for (const mutation of mutations) {
    for (const node of mutation.addedNodes) {
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const menus = collectMenus(node);
      menus.forEach((menu) => scheduleMenuProcessing(menu));
    }
  }
});

function boot() {
  if (!document.body) return;
  menuObserver.observe(document.body, { childList: true, subtree: true });
  collectMenus(document.body).forEach(scheduleMenuProcessing);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

function collectMenus(rootNode) {
  const menus = [];
  if (rootNode.matches?.(STUDIO_SELECTORS.MENU_CONTENT)) menus.push(rootNode);
  rootNode.querySelectorAll?.(STUDIO_SELECTORS.MENU_CONTENT).forEach((menu) => menus.push(menu));
  return menus;
}

function scheduleMenuProcessing(menuContent) {
  window.setTimeout(() => processMenu(menuContent), 40);
}

function processMenu(menuContent) {
  if (!menuContent || processedMenus.has(menuContent) || menuContent.getAttribute(PROCESSED_ATTR) === 'true') return;
  if (menuContent.querySelector(`[${ACTION_ATTR}]`)) {
    processedMenus.add(menuContent);
    menuContent.setAttribute(PROCESSED_ATTR, 'true');
    return;
  }

  const triggerBtn = findMenuTrigger(menuContent);
  if (!triggerBtn) return;

  const targetElement = findResponseElementFromTrigger(triggerBtn);
  if (!targetElement || getVisibleText(targetElement).length < 3) return;

  injectButtons(menuContent, targetElement);
  processedMenus.add(menuContent);
  menuContent.setAttribute(PROCESSED_ATTR, 'true');
}

function findMenuTrigger(menuContent) {
  const panel = menuContent.closest(STUDIO_SELECTORS.MENU_PANEL);
  const panelId = panel?.id || menuContent.closest('[id]')?.id;

  if (panelId) {
    const safePanelId = CSS.escape(panelId);
    const controls = document.querySelector(`button[aria-controls="${safePanelId}"], [aria-controls="${safePanelId}"]`);
    if (controls) return controls;
  }

  const expanded = Array.from(document.querySelectorAll('button[aria-expanded="true"], [aria-expanded="true"]'))
    .filter((el) => el.offsetParent !== null);
  if (expanded.length) return expanded[expanded.length - 1];

  const rect = panel?.getBoundingClientRect?.() || menuContent.getBoundingClientRect?.();
  if (!rect) return null;

  const candidates = Array.from(document.querySelectorAll('button, [role="button"]'))
    .filter((btn) => btn.offsetParent !== null)
    .map((btn) => ({ btn, distance: distanceBetweenRects(rect, btn.getBoundingClientRect()) }))
    .sort((a, b) => a.distance - b.distance);
  return candidates[0]?.btn || null;
}

function distanceBetweenRects(a, b) {
  const ax = a.left + a.width / 2;
  const ay = a.top + a.height / 2;
  const bx = b.left + b.width / 2;
  const by = b.top + b.height / 2;
  return Math.hypot(ax - bx, ay - by);
}

function getVisibleText(element) {
  return (element?.innerText || element?.textContent || '').replace(/\s+/g, ' ').trim();
}

function findResponseElementFromTrigger(triggerBtn) {
  const candidates = [];
  let node = triggerBtn;
  let depth = 0;

  while (node && node !== document.body && depth < 16) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const text = getVisibleText(node);
      const hasTextarea = Boolean(node.querySelector?.('textarea, [contenteditable="true"]'));
      const hasResponseChild = STUDIO_SELECTORS.RESPONSE_TEXT.some((selector) => node.matches?.(selector) || node.querySelector?.(selector));
      const className = String(node.className || '').toLowerCase();
      const semanticHint = /response|model|message|turn|conversation|markdown|candidate|answer/.test(className);

      if (!hasTextarea && text.length > 20 && (hasResponseChild || semanticHint || depth <= 8)) {
        candidates.push({ element: node, score: scoreResponseCandidate(node, depth) });
      }
    }
    node = node.parentElement;
    depth += 1;
  }

  const directMatches = [];
  for (const selector of STUDIO_SELECTORS.RESPONSE_TEXT) {
    document.querySelectorAll(selector).forEach((el) => {
      const text = getVisibleText(el);
      if (text.length < 20) return;
      const triggerRect = triggerBtn.getBoundingClientRect();
      const rect = el.getBoundingClientRect();
      const verticalDistance = Math.abs((rect.top + rect.bottom) / 2 - (triggerRect.top + triggerRect.bottom) / 2);
      directMatches.push({ element: el, score: verticalDistance + Math.abs(rect.left - triggerRect.left) * 0.1 });
    });
  }

  if (directMatches.length) {
    const bestDirect = directMatches.sort((a, b) => a.score - b.score)[0]?.element;
    if (bestDirect && isElementNearTrigger(bestDirect, triggerBtn)) return bestDirect;
  }

  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.element || null;
}

function isElementNearTrigger(element, triggerBtn) {
  const a = element.getBoundingClientRect();
  const b = triggerBtn.getBoundingClientRect();
  return Math.abs((a.top + a.bottom) / 2 - (b.top + b.bottom) / 2) < Math.max(window.innerHeight * 0.55, 380);
}

function scoreResponseCandidate(element, depth) {
  const textLength = Math.min(getVisibleText(element).length, 4000);
  const className = String(element.className || '').toLowerCase();
  const semantic = /response|model|message|turn|conversation|markdown|candidate|answer/.test(className) ? 900 : 0;
  const hasMarkdown = element.querySelector?.('markdown-viewer, ms-markdown, pre, code, table, ol, ul') ? 500 : 0;
  const penalty = depth * 70 + (element.querySelector?.('textarea, [contenteditable="true"]') ? 2000 : 0);
  return semantic + hasMarkdown + textLength - penalty;
}

function injectButtons(menuContent, targetElement) {
  const items = Array.from(menuContent.querySelectorAll(STUDIO_SELECTORS.MENU_ITEM));
  const insertionPoint = items.find((item) => /copy as text/i.test(item.textContent))
    || items.find((item) => /copy/i.test(item.textContent))
    || items.find((item) => /delete|report/i.test(item.textContent));

  const buttons = [
    createMenuButton('Export to Google Docs', ICONS.DOCS, async () => {
      const html = prepareHtmlForDocs(targetElement);
      await handleDocsExport(html);
    }),
    createMenuButton('Download as Word (.docx)', ICONS.DOCX, async () => {
      await handleDocxExport(targetElement);
    }),
    createMenuButton('Download as Markdown (.md)', ICONS.MARKDOWN, async () => {
      await handleMarkdownExport(targetElement);
    }),
    createMenuButton('Download as HTML (.html)', ICONS.HTML, async () => {
      await handleHtmlExport(targetElement);
    }),
    createMenuButton('Save response as PNG', ICONS.PNG, async () => {
      await handlePngExport(targetElement);
    })
  ];

  if (insertionPoint?.parentNode) {
    buttons.forEach((btn) => insertionPoint.parentNode.insertBefore(btn, insertionPoint));
  } else {
    buttons.forEach((btn) => menuContent.appendChild(btn));
  }
}

function createMenuButton(text, svgIcon, onClick) {
  const btn = document.createElement('button');
  btn.className = 'mat-mdc-menu-item mat-mdc-focus-indicator studio-ultimate-btn';
  btn.type = 'button';
  btn.setAttribute('role', 'menuitem');
  btn.setAttribute(ACTION_ATTR, text.toLowerCase().replace(/\s+/g, '-'));
  btn.setAttribute('aria-label', text);

  Object.assign(btn.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    width: 'calc(100% - 8px)',
    minHeight: '40px',
    padding: '10px 12px',
    margin: '2px 4px',
    border: '0',
    borderRadius: '8px',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    font: '500 14px/1.25 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    textAlign: 'left',
    transition: 'background-color .16s ease, transform .16s ease',
    userSelect: 'none',
    position: 'relative',
    zIndex: '1000'
  });

  btn.innerHTML = `${svgIcon}<span>${escapeText(text)}</span>`;
  btn.addEventListener('mouseenter', () => { btn.style.backgroundColor = 'rgba(128,128,128,.16)'; });
  btn.addEventListener('mouseleave', () => { btn.style.backgroundColor = 'transparent'; btn.style.transform = 'none'; });
  btn.addEventListener('pointerdown', () => { btn.style.transform = 'scale(.99)'; });
  btn.addEventListener('pointerup', () => { btn.style.transform = 'none'; });

  btn.addEventListener('click', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    closeOverlayMenu();
    try {
      await onClick();
    } catch (error) {
      console.error('[Studio Ultimate] Action failed:', error);
      showNotification({ message: error.message || 'Action failed', type: 'error' });
    }
  });

  return btn;
}

function closeOverlayMenu() {
  const backdrop = document.querySelector('.cdk-overlay-backdrop');
  if (backdrop) backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
}

function escapeText(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[char]));
}

function sanitizeClone(element) {
  const clone = cloneRenderedTree(element);

  clone.querySelectorAll(STUDIO_SELECTORS.CLEANUP).forEach((el) => el.remove());
  clone.querySelectorAll('script, style, iframe, object, embed, canvas, video, audio').forEach((el) => el.remove());

  clone.querySelectorAll('*').forEach((el) => {
    [...el.attributes].forEach((attr) => {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on')) el.removeAttribute(attr.name);
      if (['aria-hidden', 'tabindex', 'jsaction', 'data-testid', 'data-test-id'].includes(name)) el.removeAttribute(attr.name);
    });
  });

  normalizeUnsupportedTags(clone);
  return clone;
}

function cloneRenderedTree(sourceNode) {
  if (!sourceNode) return document.createElement('div');
  const clone = cloneRenderedNode(sourceNode);
  return clone.nodeType === Node.ELEMENT_NODE ? clone : document.createElement('div');
}

function cloneRenderedNode(sourceNode) {
  if (sourceNode.nodeType === Node.TEXT_NODE) return document.createTextNode(sourceNode.nodeValue || '');
  if (sourceNode.nodeType !== Node.ELEMENT_NODE && sourceNode.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return document.createTextNode('');

  const target = sourceNode.nodeType === Node.DOCUMENT_FRAGMENT_NODE
    ? document.createDocumentFragment()
    : sourceNode.cloneNode(false);

  if (sourceNode.nodeType === Node.ELEMENT_NODE) {
    copyComputedExportFormatting(sourceNode, target);
  }

  const shadowText = sourceNode.shadowRoot ? getVisibleTextFromAnyNode(sourceNode.shadowRoot) : '';
  const lightText = getVisibleTextFromAnyNode(sourceNode);
  const shouldUseShadow = Boolean(sourceNode.shadowRoot && shadowText.trim().length > 0);

  if (shouldUseShadow) {
    Array.from(sourceNode.shadowRoot.childNodes || []).forEach((child) => target.appendChild(cloneRenderedNode(child)));
    // Some components expose slots/light DOM around the rendered markdown. Keep only if it is not a duplicate shell.
    if (lightText && shadowText && !normalizeComparableText(shadowText).includes(normalizeComparableText(lightText).slice(0, 80))) {
      Array.from(sourceNode.childNodes || []).forEach((child) => target.appendChild(cloneRenderedNode(child)));
    }
  } else {
    Array.from(sourceNode.childNodes || []).forEach((child) => target.appendChild(cloneRenderedNode(child)));
  }

  return target;
}

function getVisibleTextFromAnyNode(node) {
  if (!node) return '';
  if (node.nodeType === Node.ELEMENT_NODE) return node.innerText || node.textContent || '';
  return node.textContent || '';
}

function normalizeComparableText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function copyComputedExportFormatting(source, target) {
  if (!source || !target || target.nodeType !== Node.ELEMENT_NODE) return;
  try {
    const computed = window.getComputedStyle(source);
    const textDecorationLine = String(computed.textDecorationLine || computed.webkitTextDecorationLine || '').toLowerCase();
    const weightNumber = Number.parseInt(computed.fontWeight, 10);
    const fontSize = Number.parseFloat(computed.fontSize || '');

    const tag = target.tagName || '';
    // Do not copy page/UI alignment or background from AI Studio/Gemini.
    // Google Docs export should only preserve semantic text formatting, not UI layout.
    if (Number.isFinite(fontSize) && fontSize >= 18) {
      target.dataset.studioLargeText = String(Math.round(fontSize));
    }

    if ((Number.isFinite(weightNumber) && weightNumber >= 600) || /bold|bolder/i.test(computed.fontWeight || '')) {
      target.style.fontWeight = '700';
      target.dataset.studioBold = 'true';
    }
    if (/italic|oblique/i.test(computed.fontStyle || '')) {
      target.style.fontStyle = 'italic';
      target.dataset.studioItalic = 'true';
    }

    const decorations = [];
    if (textDecorationLine.includes('underline')) {
      decorations.push('underline');
      target.dataset.studioUnderline = 'true';
    }
    if (textDecorationLine.includes('line-through')) {
      decorations.push('line-through');
      target.dataset.studioStrike = 'true';
    }
    if (decorations.length) target.style.textDecoration = decorations.join(' ');
  } catch (_) {}
}

function copyRenderedInlineFormatting(source, target) {
  // Compatibility wrapper retained for older call sites. The new pipeline clones
  // computed formatting directly through cloneRenderedTree().
  if (!source || !target || source.nodeType !== Node.ELEMENT_NODE || target.nodeType !== Node.ELEMENT_NODE) return;
  copyComputedExportFormatting(source, target);
  const sourceChildren = Array.from(source.children || []);
  const targetChildren = Array.from(target.children || []);
  for (let i = 0; i < Math.min(sourceChildren.length, targetChildren.length); i += 1) {
    copyRenderedInlineFormatting(sourceChildren[i], targetChildren[i]);
  }
}

function normalizeUnsupportedTags(root) {
  const known = new Set([
    'A', 'ABBR', 'B', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'DIV', 'EM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'HR', 'I', 'IMG', 'INPUT', 'LI', 'MARK', 'OL', 'P', 'PRE', 'S', 'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP',
    'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'U', 'UL'
  ]);

  Array.from(root.querySelectorAll('*')).forEach((el) => {
    if (known.has(el.tagName)) return;
    const replacement = document.createElement(el.children.length ? 'div' : 'span');
    replacement.innerHTML = el.innerHTML;
    replacement.setAttribute('style', el.getAttribute('style') || '');
    for (const [key, value] of Object.entries(el.dataset || {})) replacement.dataset[key] = value;
    el.replaceWith(replacement);
  });
}

function buildSemanticExportRoot(element) {
  if (!element) return document.createElement('div');
  const rawText = preserveLineBreakText(element);
  const clone = sanitizeClone(element);

  if (shouldRenderMarkdownFallback(clone, rawText)) {
    clone.innerHTML = renderMarkdownToHtml(rawText);
  }

  normalizeExportStructure(clone);
  renderInlineMarkdownTextNodes(clone);
  materializeSemanticRichText(clone);
  convertTaskInputsToGlyphs(clone);
  removeDocumentBackgrounds(clone);
  return clone;
}

function prepareHtmlForDocs(element) {
  if (!element) return '';
  const clone = buildSemanticExportRoot(element);

  applyGoogleDocsInlineStyles(clone);
  classicizeRichTextForGoogleDocs(clone);
  compactVerticalWhitespace(clone);
  trimLeadingExportWhitespace(clone);
  removeDocumentBackgrounds(clone);

  let html = cleanExportHtmlString(clone.innerHTML)
    .replace(/\\rightarrow/g, '&#8594;')
    .replace(/\\leftarrow/g, '&#8592;')
    .replace(/\\\[/g, '$$')
    .replace(/\\\]/g, '$$');

  return `<!doctype html>
<html>
<head>
  <meta charset="UTF-8">
  <meta name="generator" content="Studio Ultimate">
  <style>
    @page { margin-top: 0.5in; margin-right: 0.5in; margin-bottom: 0.5in; margin-left: 0.7in; }
    html { margin: 0; padding: 0; }
    body {
      font-family: 'Comfortaa', Arial, sans-serif;
      font-size: 11pt;
      line-height: 1.18;
      color: #202124;
      margin: 0;
      text-align: left;
      background: none;
    }
    p, div, span, li, blockquote, pre, h1, h2, h3, h4, h5, h6 { text-align: left; background: none; }
    p { margin: 0 0 2pt 0; line-height: 1.18; }
    p:empty, div:empty { margin: 0; line-height: 0; font-size: 0; }
    .studio-tight-spacer { margin: 0; padding: 0; height: 3pt; line-height: 3pt; font-size: 3pt; }
    b, strong { font-weight: 700; }
    i, em { font-style: italic; }
    u { text-decoration: underline; }
    s, strike, del { text-decoration: line-through; }
    mark { background: none; padding: 0; }
    span, div, p { background: none; }
    ul, ol { margin-top: 1pt; margin-bottom: 2pt; padding-left: 18pt; line-height: 1.16; }
    li { margin: 0.25pt 0; line-height: 1.16; }
    h1 { font-size: 22pt; line-height: 1.12; margin: 8pt 0 3pt 0; font-weight: 700; }
    h2 { font-size: 17pt; line-height: 1.12; margin: 7pt 0 3pt 0; font-weight: 700; }
    h3 { font-size: 14pt; line-height: 1.14; margin: 6pt 0 2pt 0; font-weight: 700; }
    h4 { font-size: 12.5pt; line-height: 1.14; margin: 5pt 0 2pt 0; font-weight: 700; }
    h5 { font-size: 11.5pt; line-height: 1.15; margin: 4pt 0 2pt 0; font-weight: 700; }
    h6 { font-size: 11pt; line-height: 1.15; margin: 3pt 0 1.5pt 0; font-weight: 700; }
    hr { border: 0; border-top: 1pt solid #dadce0; margin: 5pt 0; }
    table {
      border-collapse: collapse;
      border-spacing: 0;
      width: 100%;
      max-width: 100%;
      table-layout: fixed;
      margin: 3pt 0 4pt 0;
      font-size: 9.25pt;
      line-height: 1.10;
      text-align: left;
    }
    th, td {
      border: 0.75pt solid #dadce0;
      padding: 2pt 3pt;
      vertical-align: top;
      overflow-wrap: anywhere;
      word-break: break-word;
      white-space: normal;
    }
    th { background: none; font-weight: 700; text-align: left; }
    td { text-align: left; }
    .studio-flowchart {
      text-align: left;
      margin: 4pt 0;
      padding: 4pt 6pt;
      border: 0.75pt solid #dadce0;
      background: none;
      font-family: 'Comfortaa', Arial, sans-serif;
      line-height: 1.16;
      max-width: 100%;
    }
    .studio-flowchart, .studio-flowchart * { text-align: left; }
    .studio-flowchart p { text-align: left; margin: 0.5pt 0; line-height: 1.16; }
    .studio-math-block {
      text-align: left;
      margin: 4pt 0;
      padding: 3pt 6pt;
      font-family: 'Courier New', monospace;
      white-space: pre-wrap;
      background: none;
      border: 0.75pt solid #dadce0;
    }
    .studio-inline-math { font-family: 'Courier New', monospace; }
    .studio-task-checkbox { font-family: Arial, sans-serif; font-weight: 700; }
    td p, th p { margin: 0 0 1pt 0; line-height: 1.10; }
    td ul, td ol, th ul, th ol { margin: 0.5pt 0 0.5pt 12pt; padding-left: 12pt; line-height: 1.10; }
    td li, th li { margin: 0; }
    pre, code { font-family: 'Courier New', monospace; }
    pre { white-space: pre-wrap; }
  </style>
</head>
<body>${html}</body>
</html>`;
}

function cleanExportHtmlString(html) {
  return String(html || '')
    .replace(/^[\s\u00a0\u200B-\u200D\uFEFF]+/, '')
    .replace(/^(?:<br\s*\/?\s*>|<div[^>]*class=["'][^"']*studio-tight-spacer[^"']*["'][^>]*>[\s\S]*?<\/div>|<p[^>]*>(?:\s|&nbsp;|<br\s*\/?\s*>)*<\/p>|<div[^>]*>(?:\s|&nbsp;|<br\s*\/?\s*>)*<\/div>)+/i, '')
    .trimStart();
}

function trimLeadingExportWhitespace(root) {
  if (!root) return;

  const isEmptyBlock = (node) => {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return false;
    if (node.matches('br,.studio-tight-spacer')) return true;
    if (!/^(P|DIV|SECTION|ARTICLE|MAIN|SPAN)$/i.test(node.tagName)) return false;
    if (node.querySelector('img,table,pre,code,svg,math,input,hr,h1,h2,h3,h4,h5,h6,ul,ol,blockquote')) return false;
    const text = (node.textContent || '').replace(/\u00a0/g, ' ').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    return !text;
  };

  while (root.firstChild) {
    const node = root.firstChild;
    if (node.nodeType === Node.TEXT_NODE) {
      node.nodeValue = String(node.nodeValue || '').replace(/^[\s\u00a0\u200B-\u200D\uFEFF]+/, '');
      if (!node.nodeValue) { node.remove(); continue; }
      break;
    }
    if (isEmptyBlock(node)) { node.remove(); continue; }
    break;
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (parent && parent.closest('pre,code,textarea')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  const firstText = walker.nextNode();
  if (firstText) {
    firstText.nodeValue = String(firstText.nodeValue || '').replace(/^[\t \r\n\u00a0\u200B-\u200D\uFEFF]+/, '');
  }
}

function preserveLineBreakText(element) {
  const pieces = [];
  collectVisibleTextWithBreaks(element, pieces);
  const text = pieces.join('') || element.innerText || element.textContent || '';
  return text
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function collectVisibleTextWithBreaks(node, pieces) {
  if (!node) return;
  if (node.nodeType === Node.TEXT_NODE) {
    pieces.push(node.nodeValue || '');
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;

  const tag = node.tagName || '';
  if (tag === 'BR') {
    pieces.push('\n');
    return;
  }
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;

  const isBlock = /^(P|DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|LI|UL|OL|TABLE|TR|BLOCKQUOTE|PRE|H[1-6])$/.test(tag);
  if (isBlock && pieces.length && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');

  const sourceChildren = node.shadowRoot ? Array.from(node.shadowRoot.childNodes) : Array.from(node.childNodes || []);
  sourceChildren.forEach((child) => collectVisibleTextWithBreaks(child, pieces));

  if (isBlock && pieces.length && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
}

function shouldRenderMarkdownFallback(clone, rawText) {
  if (!rawText || rawText.length < 12) return false;
  const markerScore = markdownMarkerScore(rawText);
  if (markerScore < 1) return false;

  const richSelector = 'h1,h2,h3,h4,h5,h6,ul,ol,li,strong,b,em,i,u,s,strike,del,table,blockquote,pre,code,hr';
  const richCount = clone.querySelectorAll(richSelector).length;
  const literalMarkerStillVisible = /(^|\n)\s{0,3}#{1,6}\s+\S|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|(^|\n)\s*```|(^|\n)\s*\|.+\|\s*\n\s*\|?\s*:?-{3,}:?\s*\|/m.test(rawText);
  const missingCriticalMarkup = (rawText.includes('```') && !clone.querySelector('pre,code'))
    || (isAnyMarkdownTable(rawText) && !clone.querySelector('table'))
    || (/\$\$[\s\S]+?\$\$/.test(rawText) && !clone.querySelector('.studio-math-block'))
    || (/\*\*[^*\n]+\*\*/.test(rawText) && !clone.querySelector('strong,b'));

  return richCount < 3 || literalMarkerStillVisible || missingCriticalMarkup;
}

function markdownMarkerScore(rawText) {
  return [
    /(^|\n)\s{0,3}#{1,6}\s+\S/,
    /(^|\n)\s*[-*+]\s+\S/,
    /(^|\n)\s*(?:\d+|[A-Za-z]|[ivxlcdmIVXLCDM]+)[.)]\s+\S/,
    /\*\*[^*\n]+\*\*|__[^_\n]+__/,
    /\*[^*\n]+\*|_[^_\n]+_|~~[^~\n]+~~/,
    /(^|\n)\s*```/,
    /(^|\n)\s*>\s+\S/,
    /(^|\n)\s*\|.+\|\s*\n\s*\|?\s*:?-{3,}:?\s*\|/,
    /(^|\n)\s*(---|\*\*\*|___)\s*($|\n)/,
    /\$\$[\s\S]+?\$\$|\$[^$\n]+\$/,
    /!\[[^\]]*\]\(https?:\/\/[^\s)]+\)|\[[^\]]+\]\(https?:\/\/[^\s)]+\)/
  ].reduce((score, pattern) => score + (pattern.test(rawText) ? 1 : 0), 0);
}

function isAnyMarkdownTable(rawText) {
  return /(^|\n)\s*\|.+\|\s*\n\s*\|?\s*:?-{3,}:?\s*\|/m.test(rawText || '');
}

function renderMarkdownToHtml(markdown) {
  const lines = String(markdown || '').replace(/\r\n?/g, '\n').split('\n');
  const output = [];
  const listStack = [];
  let i = 0;

  const closeLists = (targetLevel = -1) => {
    while (listStack.length > targetLevel + 1) {
      const item = listStack.pop();
      if (item) output.push(`</${item.tag}>`);
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      closeLists();
      i += 1;
      continue;
    }

    const fence = trimmed.match(/^```\s*([A-Za-z0-9_+.-]*)\s*$/);
    if (fence) {
      closeLists();
      const language = fence[1] || '';
      const code = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const langAttr = language ? ` data-language="${escapeHtml(language)}"` : '';
      output.push(`<pre${langAttr}><code>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }

    if (trimmed === '$$') {
      closeLists();
      const math = [];
      i += 1;
      while (i < lines.length && lines[i].trim() !== '$$') {
        math.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      output.push(`<div class="studio-math-block">${escapeHtml(math.join('\n'))}</div>`);
      continue;
    }

    const singleLineMath = trimmed.match(/^\$\$([\s\S]+)\$\$$/);
    if (singleLineMath) {
      closeLists();
      output.push(`<div class="studio-math-block">${escapeHtml(singleLineMath[1].trim())}</div>`);
      i += 1;
      continue;
    }

    if (/^(---|\*\*\*|___)\s*$/.test(trimmed)) {
      closeLists();
      output.push('<hr>');
      i += 1;
      continue;
    }

    if (isMarkdownTableStart(lines, i)) {
      closeLists();
      const table = parseMarkdownTable(lines, i);
      output.push(table.html);
      i = table.nextIndex;
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      closeLists();
      const level = Math.min(heading[1].length, 6);
      output.push(`<h${level}>${renderInlineMarkdown(heading[2].replace(/\s+#+\s*$/, ''))}</h${level}>`);
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      closeLists();
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      output.push(`<blockquote>${quoteLines.map(renderInlineMarkdown).join('<br>')}</blockquote>`);
      continue;
    }

    const list = line.match(/^(\s*)([-*+]|(?:\d+|[A-Za-z]|[ivxlcdmIVXLCDM]+)[.)])\s+(.+)$/);
    if (list) {
      const level = Math.min(Math.floor(list[1].replace(/\t/g, '  ').length / 2), 6);
      const marker = list[2];
      const markerValue = marker.replace(/[.)]$/, '');
      const ordered = /(?:\d+|[A-Za-z]|[ivxlcdmIVXLCDM]+)[.)]/.test(marker) && !/^[-*+]$/.test(marker);
      const tag = ordered ? 'ol' : 'ul';
      const type = listTypeForMarker(markerValue, ordered);
      const start = listStartForMarker(markerValue, ordered);

      closeLists(level - 1);
      const current = listStack[level];
      if (!current || current.tag !== tag || current.type !== type) {
        closeLists(level - 1);
        const typeAttr = type ? ` type="${type}"` : '';
        const startAttr = start && start !== 1 ? ` start="${start}"` : '';
        output.push(`<${tag}${typeAttr}${startAttr}>`);
        listStack[level] = { tag, type };
      }

      let itemHtml = renderInlineMarkdown(list[3]);
      itemHtml = itemHtml.replace(/^\[x\]\s*/i, '<span class="studio-task-checkbox">☑</span> ')
                         .replace(/^\[ \]\s*/i, '<span class="studio-task-checkbox">☐</span> ');
      output.push(`<li>${itemHtml}</li>`);
      i += 1;
      continue;
    }

    closeLists();
    const para = [trimmed];
    i += 1;
    while (i < lines.length && lines[i].trim() && !isBlockStarter(lines, i)) {
      para.push(lines[i].trim());
      i += 1;
    }
    output.push(`<p>${renderInlineMarkdown(para.join(' '))}</p>`);
  }

  closeLists();
  return output.join('\n');
}

function listTypeForMarker(markerValue, ordered) {
  if (!ordered) return '';
  if (/^[a-z]$/.test(markerValue)) return 'a';
  if (/^[A-Z]$/.test(markerValue)) return 'A';
  if (/^[ivxlcdm]+$/.test(markerValue)) return 'i';
  if (/^[IVXLCDM]+$/.test(markerValue)) return 'I';
  return '1';
}

function listStartForMarker(markerValue, ordered) {
  if (!ordered) return 1;
  if (/^\d+$/.test(markerValue)) return Number(markerValue);
  if (/^[A-Za-z]$/.test(markerValue)) return markerValue.toLowerCase().charCodeAt(0) - 96;
  return 1;
}

function isBlockStarter(lines, index) {
  const value = lines[index] || '';
  const trimmed = value.trim();
  return /^```/.test(trimmed)
    || trimmed === '$$'
    || /^\$\$[\s\S]+\$\$$/.test(trimmed)
    || /^(---|\*\*\*|___)\s*$/.test(trimmed)
    || /^(#{1,6})\s+/.test(trimmed)
    || /^>\s?/.test(trimmed)
    || /^(\s*)([-*+]|(?:\d+|[A-Za-z]|[ivxlcdmIVXLCDM]+)[.)])\s+/.test(value)
    || isMarkdownTableStart(lines, index);
}

function isMarkdownTableStart(lines, index) {
  const current = lines[index] || '';
  const next = lines[index + 1] || '';
  return current.includes('|') && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(next);
}

function splitMarkdownTableRow(row) {
  const cells = [];
  let current = '';
  let escaped = false;
  const normalized = row.trim().replace(/^\|/, '').replace(/\|$/, '');
  for (const char of normalized) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      current += char;
      continue;
    }
    if (char === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

function parseMarkdownTable(lines, startIndex) {
  const headers = splitMarkdownTableRow(lines[startIndex]);
  const alignments = splitMarkdownTableRow(lines[startIndex + 1]).map(parseTableAlignment);
  let i = startIndex + 2;
  const rows = [];
  while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
    rows.push(splitMarkdownTableRow(lines[i]));
    i += 1;
  }

  const cellStyle = (col) => {
    const align = alignments[col] || 'left';
    return ` data-studio-align="${align}" style="text-align:${align}"`;
  };
  const head = `<thead><tr>${headers.map((cell, col) => `<th${cellStyle(col)}>${renderInlineMarkdown(cell)}</th>`).join('')}</tr></thead>`;
  const body = `<tbody>${rows.map((row) => `<tr>${headers.map((_, col) => `<td${cellStyle(col)}>${renderInlineMarkdown(row[col] || '')}</td>`).join('')}</tr>`).join('')}</tbody>`;
  return { html: `<table>${head}${body}</table>`, nextIndex: i };
}

function parseTableAlignment(value) {
  const cell = String(value || '').trim();
  if (/^:-+:$/.test(cell)) return 'center';
  if (/^-+:$/.test(cell)) return 'right';
  return 'left';
}

function renderInlineMarkdown(value) {
  let source = String(value || '');
  const placeholders = [];
  const stash = (html) => {
    const token = `\u0000STUDIO${placeholders.length}\u0000`;
    placeholders.push({ token, html });
    return token;
  };

  source = source.replace(/!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, alt, url) => stash(`<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}">`));
  source = source.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => stash(`<a href="${escapeHtml(url)}">${escapeHtml(label)}</a>`));
  source = source.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));
  source = source.replace(/\$([^$\n]+)\$/g, (_, math) => stash(`<span class="studio-inline-math">${escapeHtml(math)}</span>`));

  let html = escapeHtml(source);

  html = html.replace(/\*\*\*([\s\S]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  html = html.replace(/___([\s\S]+?)___/g, '<strong><em>$1</em></strong>');
  html = html.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/__([^_\n]+?)__/g, '<strong>$1</strong>');
  html = html.replace(/~~([^~\n]+?)~~/g, '<s>$1</s>');
  html = html.replace(/\+\+([^+\n]+?)\+\+/g, '<u>$1</u>');
  html = html.replace(/==([^=\n]+?)==/g, '<mark>$1</mark>');
  html = html.replace(/(^|[\s([{])\*([^*\n]+?)\*/g, '$1<em>$2</em>');
  html = html.replace(/(^|[\s([{])_([^_\n]+?)_/g, '$1<em>$2</em>');

  placeholders.forEach(({ token, html: replacement }) => {
    html = html.replaceAll(escapeHtml(token), replacement).replaceAll(token, replacement);
  });

  return html;
}

function renderInlineMarkdownTextNodes(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !hasInlineMarkdownMarkers(node.nodeValue)) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent || parent.closest('script,style,textarea,pre,code,a')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  while (walker.nextNode()) nodes.push(walker.currentNode);

  nodes.forEach((node) => {
    const html = renderInlineMarkdown(node.nodeValue || '');
    if (html === escapeHtml(node.nodeValue || '')) return;
    const template = document.createElement('template');
    template.innerHTML = html;
    node.replaceWith(template.content.cloneNode(true));
  });
}

function hasInlineMarkdownMarkers(value) {
  return /\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_|~~[^~\n]+~~|\+\+[^+\n]+\+\+|`[^`\n]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\$[^$\n]+\$/.test(String(value || ''));
}

function classicizeRichTextForGoogleDocs(root) {
  root.querySelectorAll('strong').forEach((el) => replaceTag(el, 'b'));
  root.querySelectorAll('em').forEach((el) => replaceTag(el, 'i'));
  root.querySelectorAll('s,del').forEach((el) => replaceTag(el, 'strike'));

  root.querySelectorAll('b').forEach((el) => {
    el.style.fontWeight = 'bold';
    el.setAttribute('data-studio-rich', 'bold');
  });
  root.querySelectorAll('i').forEach((el) => {
    el.style.fontStyle = 'italic';
    el.setAttribute('data-studio-rich', 'italic');
  });
  root.querySelectorAll('u').forEach((el) => {
    el.style.textDecoration = 'underline';
    el.setAttribute('data-studio-rich', 'underline');
  });
  root.querySelectorAll('strike').forEach((el) => {
    el.style.textDecoration = 'line-through';
    el.setAttribute('data-studio-rich', 'strike');
  });
}

function convertTaskInputsToGlyphs(root) {
  root.querySelectorAll('input[type="checkbox"]').forEach((input) => {
    const span = document.createElement('span');
    span.className = 'studio-task-checkbox';
    span.textContent = input.checked ? '☑' : '☐';
    input.replaceWith(span);
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
  }[char]));
}


function materializeSemanticRichText(root) {
  const textNodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest('script,style,textarea,pre,code')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    }
  });
  while (walker.nextNode()) textNodes.push(walker.currentNode);

  textNodes.forEach((textNode) => {
    const flags = collectSemanticStyleFlags(textNode.parentElement, root);
    let node = textNode;
    if (flags.bold && !hasSemanticAncestor(textNode.parentElement, root, ['STRONG', 'B'])) node = wrapNodeWithSemanticTag(node, 'b');
    if (flags.italic && !hasSemanticAncestor(textNode.parentElement, root, ['EM', 'I'])) node = wrapNodeWithSemanticTag(node, 'i');
    if (flags.underline && !hasSemanticAncestor(textNode.parentElement, root, ['U'])) node = wrapNodeWithSemanticTag(node, 'u');
    if (flags.strike && !hasSemanticAncestor(textNode.parentElement, root, ['S', 'STRIKE', 'DEL'])) node = wrapNodeWithSemanticTag(node, 'strike');
  });
}

function collectSemanticStyleFlags(startElement, root) {
  const flags = { bold: false, italic: false, underline: false, strike: false };
  for (let el = startElement; el && el.nodeType === Node.ELEMENT_NODE && root.contains(el); el = el.parentElement) {
    const tag = el.tagName || '';
    if (tag === 'STRONG' || tag === 'B' || el.dataset?.studioBold === 'true') flags.bold = true;
    if (tag === 'EM' || tag === 'I' || el.dataset?.studioItalic === 'true') flags.italic = true;
    if (tag === 'U' || el.dataset?.studioUnderline === 'true') flags.underline = true;
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || el.dataset?.studioStrike === 'true') flags.strike = true;

    const weight = String(el.style.fontWeight || '').toLowerCase();
    const weightNumber = Number.parseInt(weight, 10);
    if ((Number.isFinite(weightNumber) && weightNumber >= 600) || /bold|bolder/.test(weight)) flags.bold = true;
    if (/italic|oblique/.test(String(el.style.fontStyle || '').toLowerCase())) flags.italic = true;

    const decoration = [
      el.style.textDecoration,
      el.style.textDecorationLine,
      el.style.webkitTextDecorationLine
    ].filter(Boolean).join(' ').toLowerCase();
    if (decoration.includes('underline')) flags.underline = true;
    if (decoration.includes('line-through')) flags.strike = true;
  }
  return flags;
}

function hasSemanticAncestor(startElement, root, tagNames) {
  const wanted = new Set(tagNames);
  for (let el = startElement; el && el.nodeType === Node.ELEMENT_NODE && root.contains(el); el = el.parentElement) {
    if (wanted.has(el.tagName)) return true;
  }
  return false;
}

function wrapNodeWithSemanticTag(node, tagName) {
  if (!node || !node.parentNode) return node;
  const wrapper = document.createElement(tagName);
  node.parentNode.insertBefore(wrapper, node);
  wrapper.appendChild(node);
  return wrapper;
}

function removeDocumentBackgrounds(root) {
  root.querySelectorAll('*').forEach((el) => {
    el.style.background = 'none';
    el.style.backgroundColor = 'transparent';
    el.style.backgroundImage = 'none';
    el.style.boxShadow = 'none';
    if (el.tagName === 'MARK') {
      el.style.padding = '0';
      el.style.borderRadius = '0';
    }
  });
}

function stripAccidentalHighlights(root) {
  // Backwards-compatible alias. v5.1 intentionally strips all captured UI backgrounds.
  removeDocumentBackgrounds(root);
}

function normalizeExportStructure(root) {
  root.querySelectorAll('strong').forEach((el) => replaceTag(el, 'b'));
  root.querySelectorAll('em').forEach((el) => replaceTag(el, 'i'));
  root.querySelectorAll('s,del').forEach((el) => replaceTag(el, 'strike'));

  root.querySelectorAll('ol').forEach((ol) => {
    const type = ol.getAttribute('type');
    if (type === 'a') ol.style.listStyleType = 'lower-alpha';
    if (type === 'A') ol.style.listStyleType = 'upper-alpha';
    if (type === 'i') ol.style.listStyleType = 'lower-roman';
    if (type === 'I') ol.style.listStyleType = 'upper-roman';
  });

  promoteLargeStandaloneLinesToHeadings(root);
  normalizeFlowcharts(root);
  stripUnsafeDocumentAlignment(root);
  normalizeTables(root);
}

function stripUnsafeDocumentAlignment(root) {
  const candidates = Array.from(root.querySelectorAll('div,p,span,section,article,main,ul,ol,li,blockquote,pre,h1,h2,h3,h4,h5,h6'));
  candidates.forEach((el) => {
    if (el.closest('table')) return;
    if (el.classList?.contains('studio-flowchart') || el.closest('.studio-flowchart')) return;
    const align = String(el.style.textAlign || '').toLowerCase();
    if (['center', 'right', 'justify'].includes(align)) el.style.textAlign = 'left';
  });
}

function promoteLargeStandaloneLinesToHeadings(root) {
  root.querySelectorAll('div,p,span').forEach((el) => {
    if (el.closest('table,pre,code,li,blockquote,h1,h2,h3,h4,h5,h6')) return;
    const text = getVisibleText(el);
    if (!text || text.length > 120 || /[.!?]$/.test(text)) return;
    const size = Number(el.dataset?.studioLargeText || 0);
    const isBold = String(el.style.fontWeight || '').includes('700');
    if (size < 18 && !isBold) return;
    const level = size >= 28 ? 'h1' : size >= 23 ? 'h2' : size >= 19 ? 'h3' : 'h4';
    const heading = document.createElement(level);
    heading.innerHTML = el.innerHTML;
    if (el.style.textAlign) heading.style.textAlign = el.style.textAlign;
    el.replaceWith(heading);
  });
}

function looksLikeFlowchartText(text) {
  const value = String(text || '').trim();
  if (!value) return false;
  const arrowCount = (value.match(/(?:→|←|↓|↑|⇒|⇐|⇓|⇑|->|=>|-->|==>)/g) || []).length;
  const lineCount = value.split(/\n|<br\s*\/?\s*>/i).filter(Boolean).length;
  const startsAsFlow = /^\s*(flow\s*chart|flowchart|algorithm|sequence)\s*[:：-]/i.test(value);
  return startsAsFlow || arrowCount >= 2 || (arrowCount >= 1 && lineCount >= 2);
}

function normalizeFlowcharts(root) {
  root.querySelectorAll('pre,blockquote,p,div').forEach((el) => {
    if (el.closest('table')) return;
    const text = el.innerText || el.textContent || '';
    if (!looksLikeFlowchartText(text)) return;
    el.classList.add('studio-flowchart');
    el.style.textAlign = 'left';
    el.style.margin = '4pt 0';
    el.style.padding = '4pt 6pt';
    el.style.border = '0.75pt solid #dadce0';
    el.style.background = 'none';
    el.style.backgroundColor = 'transparent';
    el.style.maxWidth = '100%';
    el.style.lineHeight = '1.16';
    el.querySelectorAll('p,div,span,li').forEach((child) => {
      child.style.textAlign = 'left';
      child.style.background = 'none';
      child.style.backgroundColor = 'transparent';
    });
  });
}


function replaceTag(el, tagName) {
  const replacement = document.createElement(tagName);
  [...el.attributes].forEach((attr) => replacement.setAttribute(attr.name, attr.value));
  while (el.firstChild) replacement.appendChild(el.firstChild);
  el.replaceWith(replacement);
}

function normalizeTables(root) {
  root.querySelectorAll('table').forEach((table) => {
    const rows = Array.from(table.querySelectorAll('tr'));
    const columnCount = Math.max(1, ...rows.map((row) => Array.from(row.children).reduce((sum, cell) => sum + Number(cell.getAttribute('colspan') || 1), 0)));
    const compact = columnCount >= 4 || rows.length >= 6;

    table.removeAttribute('width');
    table.setAttribute('width', '100%');
    table.setAttribute('cellpadding', '0');
    table.setAttribute('cellspacing', '0');
    table.style.width = '100%';
    table.style.maxWidth = '100%';
    table.style.tableLayout = 'fixed';
    table.style.borderCollapse = 'collapse';
    table.style.borderSpacing = '0';
    table.style.margin = '3pt 0 4pt 0';
    table.style.textAlign = 'left';
    table.style.fontSize = compact ? '8.75pt' : '9.25pt';
    table.style.lineHeight = compact ? '1.08' : '1.10';

    const oldColgroup = table.querySelector('colgroup');
    if (oldColgroup) oldColgroup.remove();
    const colgroup = document.createElement('colgroup');
    const width = `${(100 / columnCount).toFixed(4)}%`;
    for (let i = 0; i < columnCount; i += 1) {
      const col = document.createElement('col');
      col.setAttribute('width', width);
      col.style.width = width;
      colgroup.appendChild(col);
    }
    table.insertBefore(colgroup, table.firstChild);

    table.querySelectorAll('th,td').forEach((cell) => {
      flattenDirectParagraphsInCell(cell);
      cell.style.padding = compact ? '1.5pt 2.5pt' : '2pt 3pt';
      cell.style.border = '0.75pt solid #dadce0';
      cell.style.verticalAlign = 'top';
      cell.style.overflowWrap = 'anywhere';
      cell.style.wordBreak = 'break-word';
      cell.style.whiteSpace = 'normal';
      const requestedAlign = String(cell.dataset?.studioAlign || '').toLowerCase();
      const existingAlign = String(cell.style.textAlign || '').toLowerCase();
      cell.style.textAlign = ['left', 'center', 'right', 'justify'].includes(requestedAlign)
        ? requestedAlign
        : (['left', 'center', 'right', 'justify'].includes(existingAlign) ? existingAlign : 'left');
      cell.querySelectorAll('p').forEach((p) => { p.style.margin = '0 0 1pt 0'; p.style.lineHeight = '1.10'; });
      cell.querySelectorAll('ul,ol').forEach((list) => {
        list.style.margin = '0.5pt 0 0.5pt 12pt';
        list.style.paddingLeft = '12pt';
      });
      cell.querySelectorAll('li').forEach((li) => { li.style.margin = '0'; });
      cell.querySelectorAll('pre,code').forEach((code) => {
        code.style.fontSize = compact ? '7.75pt' : '8.5pt';
        code.style.whiteSpace = 'pre-wrap';
        code.style.overflowWrap = 'anywhere';
      });
    });

    table.querySelectorAll('th').forEach((th) => {
      th.style.background = 'none';
      th.style.backgroundColor = 'transparent';
      th.style.fontWeight = '700';
      if (!th.dataset?.studioAlign) th.style.textAlign = 'left';
    });
  });
}

function flattenDirectParagraphsInCell(cell) {
  const directParagraphs = Array.from(cell.children).filter((child) => child.tagName === 'P');
  if (!directParagraphs.length) return;

  directParagraphs.forEach((p, index) => {
    const span = document.createElement('span');
    while (p.firstChild) span.appendChild(p.firstChild);
    p.replaceWith(span);
    if (index < directParagraphs.length - 1) span.after(document.createElement('br'));
  });
}


function isVisuallyEmptyBlock(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  if (el.closest('table,pre,code,svg,math') || el.classList?.contains('studio-flowchart') || el.classList?.contains('studio-math-block')) return false;
  if (el.querySelector('img,table,pre,code,svg,math,input,hr')) return false;
  const text = (el.textContent || '').replace(/\u00a0/g, ' ').trim();
  if (text) return false;
  return Array.from(el.childNodes).every((node) => {
    if (node.nodeType === Node.TEXT_NODE) return !node.textContent.replace(/\u00a0/g, ' ').trim();
    if (node.nodeType === Node.ELEMENT_NODE) return ['BR', 'SPAN', 'B', 'STRONG', 'I', 'EM', 'U', 'S', 'DEL'].includes(node.tagName);
    return true;
  });
}

function compactVerticalWhitespace(root) {
  const makeSpacer = () => {
    const spacer = document.createElement('div');
    spacer.className = 'studio-tight-spacer';
    spacer.innerHTML = '&nbsp;';
    spacer.style.margin = '0';
    spacer.style.padding = '0';
    spacer.style.height = '3pt';
    spacer.style.lineHeight = '3pt';
    spacer.style.fontSize = '3pt';
    return spacer;
  };

  root.querySelectorAll('p,div').forEach((el) => {
    if (!isVisuallyEmptyBlock(el)) return;
    el.replaceWith(makeSpacer());
  });

  Array.from(root.querySelectorAll('.studio-tight-spacer')).forEach((spacer) => {
    const prev = spacer.previousElementSibling;
    const next = spacer.nextElementSibling;
    if (!prev || !next || prev.classList?.contains('studio-tight-spacer')) {
      spacer.remove();
    }
  });

  root.querySelectorAll('p,div,li,blockquote').forEach((el) => {
    if (el.closest('table,pre,code')) return;
    el.style.lineHeight = el.classList?.contains('studio-tight-spacer') ? '3pt' : '1.18';
  });
}

function applyGoogleDocsInlineStyles(root) {
  root.querySelectorAll('*').forEach((el) => {
    const tag = el.tagName;
    el.style.fontFamily = tag === 'CODE' || tag === 'PRE' ? "'Courier New', monospace" : "'Comfortaa', Arial, sans-serif";
    el.style.color = el.style.color || '#202124';

    const inTable = Boolean(el.closest('table'));
    const inFlowchart = Boolean(el.classList?.contains('studio-flowchart') || el.closest('.studio-flowchart'));
    if (!inTable && !inFlowchart && /^(P|DIV|SPAN|UL|OL|LI|BLOCKQUOTE|PRE|H[1-6])$/.test(tag)) {
      el.style.textAlign = 'left';
    }

    if (/^H\d$/.test(tag)) {
      const sizes = { H1: '22pt', H2: '17pt', H3: '14pt', H4: '12.5pt', H5: '11.5pt', H6: '11pt' };
      el.style.fontSize = sizes[tag] || '12pt';
      el.style.fontWeight = '700';
      el.style.lineHeight = tag === 'H1' || tag === 'H2' ? '1.12' : '1.14';
      el.style.marginTop = tag === 'H1' ? '8pt' : tag === 'H2' ? '7pt' : '5pt';
      el.style.marginBottom = '2.5pt';
    } else if (!el.closest('table') && !el.style.fontSize) {
      el.style.fontSize = '11pt';
      el.style.lineHeight = '1.18';
    }

    if (tag === 'P') el.style.margin = '0 0 2pt 0';
    if (tag === 'UL' || tag === 'OL') {
      el.style.margin = el.closest('table') ? '0.5pt 0 0.5pt 12pt' : '1pt 0 2pt 18pt';
      el.style.paddingLeft = el.closest('table') ? '12pt' : '18pt';
    }
    if (tag === 'LI') el.style.margin = el.closest('table') ? '0' : '0.25pt 0';

    if (tag === 'B' || tag === 'STRONG') el.style.fontWeight = '700';
    if (tag === 'I' || tag === 'EM') el.style.fontStyle = 'italic';
    if (tag === 'U') el.style.textDecoration = 'underline';
    if (tag === 'S' || tag === 'DEL' || tag === 'STRIKE') el.style.textDecoration = 'line-through';
    if (tag === 'MARK') {
      el.style.background = 'transparent';
      el.style.backgroundColor = 'transparent';
      el.style.padding = '0';
    }
    if (tag === 'TABLE') {
      el.style.marginLeft = '0';
      el.style.marginRight = '0';
      el.style.textAlign = 'left';
      el.style.background = 'none';
      el.style.backgroundColor = 'transparent';
    }

    if (el.classList?.contains('studio-flowchart')) {
      el.style.textAlign = 'left';
      el.style.margin = '4pt 0';
      el.style.padding = '4pt 6pt';
      el.style.border = '0.75pt solid #dadce0';
      el.style.background = 'none';
      el.style.backgroundColor = 'transparent';
      el.style.maxWidth = '100%';
      el.querySelectorAll('p,div,span,li').forEach((child) => { child.style.textAlign = 'left'; child.style.background = 'none'; child.style.backgroundColor = 'transparent'; });
    }

    if (el.classList?.contains('studio-math-block')) {
      el.style.textAlign = 'left';
      el.style.margin = '4pt 0';
      el.style.padding = '3pt 6pt';
      el.style.border = '0.75pt solid #dadce0';
      el.style.backgroundColor = 'transparent';
      el.style.fontFamily = "'Courier New', monospace";
      el.style.whiteSpace = 'pre-wrap';
    }

    if (el.classList?.contains('studio-inline-math')) {
      el.style.fontFamily = "'Courier New', monospace";
      el.style.backgroundColor = 'transparent';
      el.style.padding = '0';
    }

    if (el.classList?.contains('studio-task-checkbox')) {
      el.style.fontFamily = 'Arial, sans-serif';
      el.style.fontWeight = '700';
    }

    if (tag === 'HR') {
      el.style.border = '0';
      el.style.borderTop = '1pt solid #dadce0';
      el.style.margin = '5pt 0';
    }

    if (tag === 'BLOCKQUOTE') {
      el.style.margin = '3pt 0 3pt 12pt';
      el.style.padding = '1pt 0 1pt 8pt';
      el.style.borderLeft = '3pt solid #dadce0';
      el.style.color = '#3c4043';
    }

    if (tag === 'PRE') {
      el.style.fontSize = '9pt';
      el.style.lineHeight = '1.14';
      el.style.whiteSpace = 'pre-wrap';
      el.style.backgroundColor = 'transparent';
      el.style.border = '1px solid #dadce0';
      el.style.padding = '4pt';
      el.style.borderRadius = '3pt';
      el.style.margin = '3pt 0';
    }

    if (tag === 'CODE') {
      el.style.fontSize = el.closest('pre') ? '9pt' : '9.5pt';
      el.style.backgroundColor = 'transparent';
      el.style.padding = el.closest('pre') ? '0' : '0.5pt 2pt';
      el.style.borderRadius = '2pt';
    }

    if (tag === 'A') {
      const href = el.getAttribute('href');
      if (href) {
        try { el.setAttribute('href', new URL(href, location.href).toString()); } catch (_) {}
      }
      el.style.color = '#1a73e8';
      el.style.textDecoration = 'underline';
    }

    if (tag === 'IMG') {
      el.style.maxWidth = '100%';
      el.style.height = 'auto';
    }
  });
}

async function handleDocsExport(htmlContent) {
  if (exportInProgress) return showNotification({ message: 'Another export is already running.', type: 'info' });
  if (!htmlContent || htmlContent.length < 10) return showNotification({ message: 'No response content found.', type: 'error' });

  exportInProgress = true;
  const originalCursor = document.body.style.cursor;
  document.body.style.cursor = 'wait';
  showNotification({ message: 'Creating Google Doc…', type: 'loading', persistent: true });

  try {
    const response = await sendRuntimeMessage({ action: 'create_doc_html', html: htmlContent });
    if (response?.success) {
      showNotification({ message: 'Document created', url: response.url, type: 'success', persistent: false });
    } else {
      throw new Error(response?.error || 'Export failed.');
    }
  } catch (error) {
    showNotification({ message: error.message || 'Export failed.', type: 'error' });
  } finally {
    exportInProgress = false;
    document.body.style.cursor = originalCursor;
  }
}

// ---------------------------------------------------------------------------
// Multi-format download exports (DOCX / Markdown / HTML)
// ---------------------------------------------------------------------------

function exportTitleFromElement(element) {
  const text = (element?.innerText || element?.textContent || '').replace(/\s+/g, ' ').trim();
  const head = text.slice(0, 60).replace(/[\\/:*?"<>|#{}%~&]+/g, '').trim() || 'Studio Ultimate Export';
  return head;
}

function exportFileBaseName(element) {
  const head = exportTitleFromElement(element)
    .replace(/[\s.]+/g, '_')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 60) || 'Studio_Ultimate_Export';
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return `${head}_${stamp}`;
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

async function handleDocxExport(targetElement) {
  if (exportInProgress) return showNotification({ message: 'Another export is already running.', type: 'info' });
  if (!targetElement) return showNotification({ message: 'No response content found.', type: 'error' });
  if (!window.StudioDocx?.fromHtmlElement) {
    return showNotification({ message: 'DOCX engine missing. Reload the page and try again.', type: 'error' });
  }

  exportInProgress = true;
  const originalCursor = document.body.style.cursor;
  document.body.style.cursor = 'wait';
  showNotification({ message: 'Building Word document…', type: 'loading', persistent: true });

  try {
    const semanticRoot = buildSemanticExportRoot(targetElement);
    classicizeRichTextForGoogleDocs(semanticRoot);
    trimLeadingExportWhitespace(semanticRoot);

    const title = exportTitleFromElement(targetElement);
    const blob = await window.StudioDocx.fromHtmlElement(semanticRoot, {
      title,
      creator: 'Studio Ultimate',
      fetchRemoteImages: false
    });

    const fileName = `${exportFileBaseName(targetElement)}.docx`;
    downloadBlob(blob, fileName);

    try {
      sendRuntimeMessage({ action: 'record_export', format: 'docx', fileName, bytes: blob.size, title });
    } catch (_) {}

    showNotification({ message: 'Word document downloaded', type: 'success' });
  } catch (error) {
    console.error('[Studio Ultimate] DOCX export failed:', error);
    showNotification({ message: error.message || 'DOCX export failed.', type: 'error' });
  } finally {
    exportInProgress = false;
    document.body.style.cursor = originalCursor;
  }
}

async function handleMarkdownExport(targetElement) {
  if (exportInProgress) return showNotification({ message: 'Another export is already running.', type: 'info' });
  if (!targetElement) return showNotification({ message: 'No response content found.', type: 'error' });

  exportInProgress = true;
  showNotification({ message: 'Building Markdown…', type: 'loading', persistent: true });

  try {
    const semanticRoot = buildSemanticExportRoot(targetElement);
    const markdown = htmlElementToMarkdown(semanticRoot).replace(/\n{3,}/g, '\n\n').trim() + '\n';
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const fileName = `${exportFileBaseName(targetElement)}.md`;
    downloadBlob(blob, fileName);

    try {
      sendRuntimeMessage({ action: 'record_export', format: 'md', fileName, bytes: blob.size, title: exportTitleFromElement(targetElement) });
    } catch (_) {}

    showNotification({ message: 'Markdown downloaded', type: 'success' });
  } catch (error) {
    console.error('[Studio Ultimate] Markdown export failed:', error);
    showNotification({ message: error.message || 'Markdown export failed.', type: 'error' });
  } finally {
    exportInProgress = false;
  }
}

async function handleHtmlExport(targetElement) {
  if (exportInProgress) return showNotification({ message: 'Another export is already running.', type: 'info' });
  if (!targetElement) return showNotification({ message: 'No response content found.', type: 'error' });

  exportInProgress = true;
  showNotification({ message: 'Building HTML…', type: 'loading', persistent: true });

  try {
    const html = prepareHtmlForDocs(targetElement);
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const fileName = `${exportFileBaseName(targetElement)}.html`;
    downloadBlob(blob, fileName);

    try {
      sendRuntimeMessage({ action: 'record_export', format: 'html', fileName, bytes: blob.size, title: exportTitleFromElement(targetElement) });
    } catch (_) {}

    showNotification({ message: 'HTML downloaded', type: 'success' });
  } catch (error) {
    console.error('[Studio Ultimate] HTML export failed:', error);
    showNotification({ message: error.message || 'HTML export failed.', type: 'error' });
  } finally {
    exportInProgress = false;
  }
}

// ---------------------------------------------------------------------------
// Markdown serializer (semantic HTML -> Markdown)
// ---------------------------------------------------------------------------

function htmlElementToMarkdown(root) {
  const out = [];
  walkMarkdown(root, { listStack: [], inTable: false }, out);
  return out.join('').replace(/[ \t]+\n/g, '\n');
}

function walkMarkdown(node, ctx, out) {
  if (!node) return;
  if (node.nodeType === Node.TEXT_NODE) {
    out.push(escapeMarkdownText(node.nodeValue || ''));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const tag = node.tagName;

  if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'NOSCRIPT') return;

  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag.substring(1));
    out.push('\n' + '#'.repeat(level) + ' ');
    Array.from(node.childNodes).forEach((child) => walkInlineMarkdown(child, out));
    out.push('\n\n');
    return;
  }

  if (tag === 'P' || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'MAIN') {
    if (node.classList?.contains('studio-tight-spacer')) return;
    if (node.classList?.contains('studio-math-block')) {
      out.push('\n$$\n' + (node.textContent || '').trim() + '\n$$\n\n');
      return;
    }
    if (node.classList?.contains('studio-flowchart')) {
      const lines = (node.innerText || node.textContent || '').split(/\r?\n/).filter(Boolean);
      out.push('\n```text\n' + lines.join('\n') + '\n```\n\n');
      return;
    }
    const before = out.length;
    Array.from(node.childNodes).forEach((child) => walkMarkdown(child, ctx, out));
    if (out.length !== before) out.push('\n\n');
    return;
  }

  if (tag === 'BR') {
    out.push('  \n');
    return;
  }

  if (tag === 'HR') {
    out.push('\n---\n\n');
    return;
  }

  if (tag === 'BLOCKQUOTE') {
    const inner = [];
    Array.from(node.childNodes).forEach((child) => walkMarkdown(child, ctx, inner));
    const text = inner.join('').trim();
    out.push('\n' + text.split('\n').map((line) => `> ${line}`).join('\n') + '\n\n');
    return;
  }

  if (tag === 'PRE') {
    const codeEl = node.querySelector('code');
    const lang = node.getAttribute('data-language') || codeEl?.getAttribute?.('data-language') || '';
    const text = codeEl ? codeEl.textContent : node.textContent;
    out.push('\n```' + (lang || '') + '\n' + (text || '').replace(/\n+$/, '') + '\n```\n\n');
    return;
  }

  if (tag === 'UL' || tag === 'OL') {
    const ordered = tag === 'OL';
    const start = Number(node.getAttribute('start') || 1);
    const depth = ctx.listStack.length;
    let counter = start;
    Array.from(node.children).forEach((child) => {
      if (child.tagName !== 'LI') return;
      const indent = '  '.repeat(depth);
      const marker = ordered ? `${counter}. ` : '- ';
      out.push(indent + marker);
      const inner = [];
      const newCtx = { ...ctx, listStack: [...ctx.listStack, { ordered, depth }] };
      Array.from(child.childNodes).forEach((grandchild) => {
        if (grandchild.nodeType === Node.ELEMENT_NODE && (grandchild.tagName === 'UL' || grandchild.tagName === 'OL')) {
          inner.push('\n');
          walkMarkdown(grandchild, newCtx, inner);
        } else {
          walkInlineMarkdown(grandchild, inner);
        }
      });
      let line = inner.join('').replace(/\n+$/, '');
      // Indent wrapped lines for nested content.
      line = line.split('\n').map((l, i) => i === 0 ? l : indent + '  ' + l).join('\n');
      out.push(line + '\n');
      counter += 1;
    });
    out.push('\n');
    return;
  }

  if (tag === 'TABLE') {
    out.push(tableToMarkdown(node));
    return;
  }

  // Fallback: inline-ish — emit inline markdown.
  walkInlineMarkdown(node, out);
}

function walkInlineMarkdown(node, out) {
  if (!node) return;
  if (node.nodeType === Node.TEXT_NODE) {
    out.push(escapeMarkdownText(node.nodeValue || ''));
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const tag = node.tagName;

  if (tag === 'BR') { out.push('  \n'); return; }

  if (tag === 'IMG') {
    const alt = (node.getAttribute('alt') || '').replace(/[[\]]/g, '');
    const src = node.getAttribute('src') || '';
    if (src) out.push(`![${alt}](${src})`);
    return;
  }

  if (tag === 'A') {
    const href = node.getAttribute('href') || '';
    const inner = [];
    Array.from(node.childNodes).forEach((child) => walkInlineMarkdown(child, inner));
    const label = inner.join('').trim() || href;
    if (href) out.push(`[${label}](${href})`);
    else out.push(label);
    return;
  }

  if (tag === 'CODE' && !node.closest('pre')) {
    const text = node.textContent || '';
    out.push('`' + text.replace(/`/g, '\\`') + '`');
    return;
  }

  if (tag === 'B' || tag === 'STRONG') {
    out.push('**');
    Array.from(node.childNodes).forEach((c) => walkInlineMarkdown(c, out));
    out.push('**');
    return;
  }
  if (tag === 'I' || tag === 'EM') {
    out.push('*');
    Array.from(node.childNodes).forEach((c) => walkInlineMarkdown(c, out));
    out.push('*');
    return;
  }
  if (tag === 'U') {
    out.push('<u>');
    Array.from(node.childNodes).forEach((c) => walkInlineMarkdown(c, out));
    out.push('</u>');
    return;
  }
  if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') {
    out.push('~~');
    Array.from(node.childNodes).forEach((c) => walkInlineMarkdown(c, out));
    out.push('~~');
    return;
  }
  if (tag === 'MARK') {
    out.push('==');
    Array.from(node.childNodes).forEach((c) => walkInlineMarkdown(c, out));
    out.push('==');
    return;
  }
  if (tag === 'SUP') {
    out.push('^');
    Array.from(node.childNodes).forEach((c) => walkInlineMarkdown(c, out));
    out.push('^');
    return;
  }
  if (tag === 'SUB') {
    out.push('~');
    Array.from(node.childNodes).forEach((c) => walkInlineMarkdown(c, out));
    out.push('~');
    return;
  }

  Array.from(node.childNodes).forEach((c) => walkInlineMarkdown(c, out));
}

function escapeMarkdownText(value) {
  return String(value || '')
    .replace(/\u00a0/g, ' ')
    .replace(/([\\`*_{}\[\]()#+!|])/g, '\\$1');
}

function tableToMarkdown(tableEl) {
  const rows = Array.from(tableEl.querySelectorAll('tr'));
  if (!rows.length) return '';

  const cellText = (cell) => {
    const inner = [];
    Array.from(cell.childNodes).forEach((child) => walkInlineMarkdown(child, inner));
    return inner.join('').replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim();
  };
  const alignFor = (cell) => {
    const value = String(cell.dataset?.studioAlign || cell.style?.textAlign || '').toLowerCase();
    if (value === 'center') return ':-:';
    if (value === 'right') return '-:';
    return '---';
  };

  const headerCells = Array.from(rows[0].children);
  const headerLine = '| ' + headerCells.map(cellText).join(' | ') + ' |';
  const sepLine = '| ' + headerCells.map(alignFor).join(' | ') + ' |';
  const bodyLines = rows.slice(1).map((row) => {
    const cells = Array.from(row.children);
    return '| ' + cells.map(cellText).join(' | ') + ' |';
  });

  return '\n' + [headerLine, sepLine, ...bodyLines].join('\n') + '\n\n';
}

function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

async function handlePngExport(element) {
  if (exportInProgress) return showNotification({ message: 'Another export is already running.', type: 'info' });
  if (!element) return showNotification({ message: 'No response content found.', type: 'error' });
  if (typeof html2canvas === 'undefined') return showNotification({ message: 'html2canvas is missing.', type: 'error' });

  exportInProgress = true;
  showNotification({ message: 'Preparing PNG…', type: 'loading', persistent: true });

  const sandbox = document.createElement('section');
  try {
    const theme = detectTheme();
    const clone = sanitizeClone(element);
    decorateCloneForPng(clone, theme);

    Object.assign(sandbox.style, {
      position: 'absolute',
      left: '-10000px',
      top: `${window.scrollY}px`,
      width: `${Math.min(Math.max(element.getBoundingClientRect().width || 800, 640), 920)}px`,
      padding: '36px',
      boxSizing: 'border-box',
      backgroundColor: theme.background,
      color: theme.text,
      fontFamily: "'Comfortaa', Arial, sans-serif",
      fontSize: '16px',
      lineHeight: '1.6',
      borderRadius: '0',
      zIndex: '-1'
    });

    const style = document.createElement('style');
    style.textContent = `
      @import url('https://fonts.googleapis.com/css2?family=Comfortaa:wght@300..700&display=swap');
      * { box-sizing: border-box; }
      img { max-width: 100%; height: auto; }
    `;
    sandbox.appendChild(style);
    sandbox.appendChild(clone);
    document.body.appendChild(sandbox);

    showNotification({ message: 'Loading font…', type: 'loading', persistent: true });
    await waitForFonts();
    await nextFrame();

    showNotification({ message: 'Rendering PNG…', type: 'loading', persistent: true });
    const canvas = await html2canvas(sandbox, {
      scale: Math.min(window.devicePixelRatio || 2, 2.5),
      useCORS: true,
      allowTaint: true,
      logging: false,
      backgroundColor: theme.background,
      width: sandbox.scrollWidth,
      height: sandbox.scrollHeight,
      windowWidth: sandbox.scrollWidth,
      windowHeight: sandbox.scrollHeight
    });

    await downloadCanvas(canvas);
    showNotification({ message: 'PNG downloaded', type: 'success' });
  } catch (error) {
    console.error('[Studio Ultimate] PNG export failed:', error);
    showNotification({ message: error.message || 'PNG export failed.', type: 'error' });
  } finally {
    exportInProgress = false;
    sandbox.remove();
  }
}

function detectTheme() {
  // v5.1: do not capture AI Studio/Gemini page background. Export surfaces are always clean white.
  return {
    isDark: false,
    background: '#ffffff',
    text: '#202124',
    muted: '#5f6368',
    border: '#dadce0',
    codeBg: '#ffffff',
    tableHeader: '#ffffff'
  };
}

function decorateCloneForPng(clone, theme) {
  clone.querySelectorAll('*').forEach((el) => {
    const tag = el.tagName;
    el.style.fontFamily = "'Comfortaa', Arial, sans-serif";
    el.style.color = theme.text;
    el.style.lineHeight = '1.6';

    const computed = getComputedStyle(el);
    ['color', 'backgroundColor', 'borderColor'].forEach((prop) => {
      if (computed[prop]?.includes('lab(') || computed[prop]?.includes('oklch(')) {
        if (prop === 'color') el.style.color = theme.text;
        if (prop === 'backgroundColor') el.style.backgroundColor = 'transparent';
        if (prop === 'borderColor') el.style.borderColor = theme.border;
      }
    });

    const inTablePng = Boolean(el.closest('table'));
    const inFlowchartPng = Boolean(el.classList?.contains('studio-flowchart') || el.closest('.studio-flowchart'));
    if (!inTablePng && !inFlowchartPng && /^(P|DIV|SPAN|UL|OL|LI|BLOCKQUOTE|PRE|H[1-6])$/.test(tag)) {
      el.style.textAlign = 'left';
    }

    if (/^H\d$/.test(tag)) {
      el.style.fontWeight = '700';
      const pngSizes = { H1: '28px', H2: '23px', H3: '20px', H4: '18px', H5: '17px', H6: '16px' };
      el.style.fontSize = pngSizes[tag] || el.style.fontSize;
      el.style.marginTop = '1em';
      el.style.marginBottom = '.45em';
    }

    if (tag === 'P') el.style.margin = '0 0 12px 0';
    if (tag === 'PRE') {
      el.style.whiteSpace = 'pre-wrap';
      el.style.overflow = 'visible';
      el.style.maxHeight = 'none';
      el.style.backgroundColor = 'transparent';
      el.style.color = theme.text;
      el.style.padding = '14px';
      el.style.borderRadius = '10px';
      el.style.border = `1px solid ${theme.border}`;
      el.style.fontFamily = "'Courier New', monospace";
    }
    if (tag === 'CODE') {
      el.style.fontFamily = "'Courier New', monospace";
      el.style.backgroundColor = 'transparent';
      el.style.borderRadius = '4px';
      el.style.padding = '2px 4px';
    }
    if (tag === 'TABLE') {
      el.style.borderCollapse = 'collapse';
      el.style.width = '100%';
      el.style.margin = '14px 0';
      el.style.tableLayout = 'fixed';
      el.style.textAlign = 'left';
    }
    if (el.classList?.contains('studio-flowchart')) {
      el.style.textAlign = 'left';
      el.style.margin = '14px 0';
      el.style.padding = '12px 14px';
      el.style.border = `1px solid ${theme.border}`;
      el.style.backgroundColor = 'transparent';
      el.style.borderRadius = '10px';
    }
    if (tag === 'TH') {
      el.style.backgroundColor = 'transparent';
      el.style.fontWeight = '700';
    }
    if (tag === 'TH' || tag === 'TD') {
      el.style.border = `1px solid ${theme.border}`;
      el.style.padding = '6px 8px';
      el.style.verticalAlign = 'top';
      el.style.lineHeight = '1.35';
    }
    if (tag === 'A') {
      el.style.color = theme.isDark ? '#8ab4f8' : '#1a73e8';
    }
  });
}

async function waitForFonts() {
  if (!document.fonts) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    return;
  }
  try {
    await Promise.race([
      Promise.all([
        document.fonts.load('400 16px Comfortaa'),
        document.fonts.load('700 18px Comfortaa'),
        document.fonts.ready
      ]),
      new Promise((resolve) => setTimeout(resolve, 2200))
    ]);
  } catch (_) {
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
}

function nextFrame() {
  return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function downloadCanvas(canvas) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('Could not create PNG blob.'));
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `Studio_Ultimate_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      resolve();
    }, 'image/png');
  });
}

function showNotification({ message, url = null, type = 'info', persistent = false }) {
  const existing = document.getElementById('studio-ultimate-toast');
  if (existing) existing.remove();

  const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
  const colors = {
    success: { bg: '#0f5132', accent: '#75d7a1' },
    error: { bg: '#5f2120', accent: '#f28b82' },
    loading: { bg: '#202124', accent: '#8ab4f8' },
    info: { bg: '#202124', accent: '#8ab4f8' }
  }[type] || { bg: '#202124', accent: '#8ab4f8' };

  const toast = document.createElement('div');
  toast.id = 'studio-ultimate-toast';
  Object.assign(toast.style, {
    position: 'fixed',
    right: isMobile ? '16px' : '24px',
    bottom: isMobile ? '18px' : '24px',
    maxWidth: isMobile ? 'calc(100vw - 32px)' : '420px',
    minWidth: isMobile ? 'auto' : '280px',
    background: colors.bg,
    color: '#fff',
    padding: '13px 14px',
    borderRadius: '14px',
    boxShadow: '0 12px 32px rgba(0,0,0,.32)',
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    zIndex: '2147483647',
    fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    fontSize: isMobile ? '14px' : '13px',
    lineHeight: '1.35',
    transform: 'translateY(16px)',
    opacity: '0',
    transition: 'opacity .18s ease, transform .18s ease'
  });

  const indicator = document.createElement('span');
  Object.assign(indicator.style, {
    width: '9px',
    height: '9px',
    borderRadius: '50%',
    flex: '0 0 auto',
    background: colors.accent,
    boxShadow: type === 'loading' ? `0 0 0 3px rgba(138,180,248,.18)` : 'none'
  });
  toast.appendChild(indicator);

  const text = document.createElement('span');
  text.textContent = message;
  text.style.flex = '1';
  toast.appendChild(text);

  if (url) {
    const openBtn = document.createElement('a');
    openBtn.textContent = 'Open';
    openBtn.href = url;
    openBtn.target = '_blank';
    openBtn.rel = 'noopener noreferrer';
    Object.assign(openBtn.style, {
      color: colors.accent,
      fontWeight: '700',
      textDecoration: 'none',
      padding: '7px 10px',
      border: `1px solid ${colors.accent}`,
      borderRadius: '999px',
      whiteSpace: 'nowrap'
    });
    toast.appendChild(openBtn);
  }

  document.body.appendChild(toast);
  requestAnimationFrame(() => {
    toast.style.opacity = '1';
    toast.style.transform = 'translateY(0)';
  });

  if (!persistent) {
    window.setTimeout(() => {
      if (!toast.isConnected) return;
      toast.style.opacity = '0';
      toast.style.transform = 'translateY(12px)';
      window.setTimeout(() => toast.remove(), 220);
    }, url ? 7000 : 4200);
  }
}
