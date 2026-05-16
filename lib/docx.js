/**
 * Studio Ultimate DOCX builder v6.0.0
 *
 * Walks a semantic HTML tree (the same one we already produce for Google Docs
 * export) and emits a fully valid Office Open XML .docx package.
 *
 * Supported semantic constructs
 *   - Headings  H1..H6  (mapped to Word's "Heading 1..6" style)
 *   - Paragraphs P / DIV
 *   - Bold / italic / underline / strikethrough / mark / sup / sub / code (run formatting)
 *   - Hyperlinks A
 *   - Bulleted and numbered lists, nested up to 6 levels (UL/OL/LI), with type
 *     hints from the markdown renderer (lower-alpha, lower-roman, etc.)
 *   - Tables with header row, cell-level alignment, border grid, fixed-layout sizing
 *   - Code blocks PRE  (mapped to "Code" paragraph style; preserves line breaks)
 *   - Horizontal rules HR
 *   - Block quotes BLOCKQUOTE
 *   - Images IMG (both data URLs and remote https URLs are inlined as PNG/JPEG)
 *   - Inline math (.studio-inline-math) and math blocks (.studio-math-block)
 *   - Task checkboxes (.studio-task-checkbox)
 *
 * Page setup
 *   Letter, portrait. Margins T/B/R = 0.5 in, L = 0.7 in (matches the Google
 *   Docs export the user already configured).
 *
 * The builder is written so that the entire pipeline runs synchronously where
 * possible. Image fetches and the final ZIP step are async.
 *
 * Exposes
 *   window.StudioDocx = { fromHtmlElement, fromHtmlString }
 */
(function attachStudioDocx(globalScope) {
  'use strict';

  if (!globalScope.StudioZip) {
    console.warn('[Studio Ultimate] StudioZip not loaded; DOCX export disabled.');
    return;
  }

  // ---------------------------------------------------------------------------
  // Constants
  // ---------------------------------------------------------------------------

  const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

  // Page geometry in twentieths-of-a-point ("twips"). 1 inch = 1440 twips.
  const PAGE = {
    width: 12240,         // 8.5 in
    height: 15840,        // 11 in
    marginTop: 720,       // 0.5 in
    marginRight: 720,     // 0.5 in
    marginBottom: 720,    // 0.5 in
    marginLeft: 1008      // 0.7 in
  };

  // Heading sizes in half-points (Word uses half-points for w:sz).
  const HEADING_HALF_POINTS = { 1: 44, 2: 34, 3: 28, 4: 25, 5: 23, 6: 22 };

  // Body text size: 11pt -> 22 half-points.
  const BODY_HALF_POINTS = 22;
  const CODE_HALF_POINTS = 18;       // ~9pt
  const SMALL_HALF_POINTS = 18;

  const MAX_LIST_DEPTH = 6;

  const NUM_BULLET = 1;
  const NUM_DECIMAL = 2;
  const NUM_LOWER_ALPHA = 3;
  const NUM_UPPER_ALPHA = 4;
  const NUM_LOWER_ROMAN = 5;
  const NUM_UPPER_ROMAN = 6;

  const NS = {
    w: 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"',
    r: 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"',
    wp: 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"',
    a: 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"',
    pic: 'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"',
    rels: 'xmlns="http://schemas.openxmlformats.org/package/2006/relationships"',
    contentTypes: 'xmlns="http://schemas.openxmlformats.org/package/2006/content-types"'
  };

  // ---------------------------------------------------------------------------
  // XML helpers
  // ---------------------------------------------------------------------------

  function xmlEscape(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;')
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  }

  function xmlAttr(name, value) {
    if (value === undefined || value === null || value === '') return '';
    return ` ${name}="${xmlEscape(value)}"`;
  }

  // ---------------------------------------------------------------------------
  // Builder state
  // ---------------------------------------------------------------------------

  class DocxState {
    constructor() {
      this.bodyXml = [];
      this.relationships = [];   // {id, type, target, targetMode?}
      this.media = [];           // {fileName, bytes, contentType}
      this.relCounter = 0;
      this.imageCounter = 0;
      this.headingCounter = 0;
    }

    addRelationship(type, target, targetMode) {
      this.relCounter += 1;
      const id = `rId${this.relCounter}`;
      this.relationships.push({ id, type, target, targetMode });
      return id;
    }

    addImage(bytes, contentType) {
      this.imageCounter += 1;
      const ext = contentType === 'image/jpeg' ? 'jpg'
        : contentType === 'image/gif' ? 'gif'
        : contentType === 'image/svg+xml' ? 'svg'
        : 'png';
      const fileName = `image${this.imageCounter}.${ext}`;
      this.media.push({ fileName, bytes, contentType });
      const relId = this.addRelationship(
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
        `media/${fileName}`
      );
      return { relId, fileName, contentType };
    }

    push(xml) {
      this.bodyXml.push(xml);
    }
  }

  // ---------------------------------------------------------------------------
  // Run formatting (rPr) and properties
  // ---------------------------------------------------------------------------

  function runPropertiesXml(props) {
    const parts = [];
    if (props.bold) parts.push('<w:b/><w:bCs/>');
    if (props.italic) parts.push('<w:i/><w:iCs/>');
    if (props.underline) parts.push('<w:u w:val="single"/>');
    if (props.strike) parts.push('<w:strike/>');
    if (props.superscript) parts.push('<w:vertAlign w:val="superscript"/>');
    if (props.subscript) parts.push('<w:vertAlign w:val="subscript"/>');
    if (props.code) parts.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/>');
    if (props.color) parts.push(`<w:color w:val="${props.color}"/>`);
    if (props.highlight) parts.push(`<w:highlight w:val="${props.highlight}"/>`);
    if (props.size) parts.push(`<w:sz w:val="${props.size}"/><w:szCs w:val="${props.size}"/>`);
    if (props.fontFamily) {
      parts.push(`<w:rFonts w:ascii="${xmlEscape(props.fontFamily)}" w:hAnsi="${xmlEscape(props.fontFamily)}"/>`);
    }
    return parts.length ? `<w:rPr>${parts.join('')}</w:rPr>` : '';
  }

  function runXml(text, props = {}, options = {}) {
    if (!text) return '';
    const safeText = String(text).replace(/\r\n?/g, '\n');
    const segments = options.preserveLineBreaks
      ? safeText.split('\n')
      : [safeText.replace(/\n/g, ' ')];

    const inner = segments.map((segment, index) => {
      const piece = `<w:t xml:space="preserve">${xmlEscape(segment)}</w:t>`;
      if (index === segments.length - 1) return piece;
      return `${piece}<w:br/>`;
    }).join('');

    const rPr = runPropertiesXml(props);
    return `<w:r>${rPr}${inner}</w:r>`;
  }

  function hyperlinkRunXml(text, props) {
    return runXml(text, { ...props, color: '1A73E8', underline: true });
  }

  // ---------------------------------------------------------------------------
  // Inline traversal: convert an HTML element subtree into <w:r> runs
  // ---------------------------------------------------------------------------

  function collectInlineRuns(node, parentProps, state, runs) {
    if (!node) return;

    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue;
      if (text) runs.push(runXml(text, parentProps));
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.tagName;

    if (tag === 'BR') {
      runs.push('<w:r><w:br/></w:r>');
      return;
    }

    if (tag === 'IMG') {
      const imageRun = imageRunXml(node, state);
      if (imageRun) runs.push(imageRun);
      return;
    }

    if (tag === 'A') {
      const href = String(node.getAttribute('href') || '').trim();
      if (href && /^https?:|^mailto:/i.test(href)) {
        const relId = state.addRelationship(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink',
          href,
          'External'
        );
        const linkProps = { ...parentProps, color: '1A73E8', underline: true };
        const innerRuns = [];
        node.childNodes.forEach((child) => collectInlineRuns(child, linkProps, state, innerRuns));
        const linkBody = innerRuns.length
          ? innerRuns.join('')
          : hyperlinkRunXml(node.textContent || href, parentProps);
        runs.push(`<w:hyperlink r:id="${relId}" w:history="1">${linkBody}</w:hyperlink>`);
      } else {
        node.childNodes.forEach((child) => collectInlineRuns(child, parentProps, state, runs));
      }
      return;
    }

    const childProps = mergeRunProps(parentProps, runPropsForElement(node));
    node.childNodes.forEach((child) => collectInlineRuns(child, childProps, state, runs));
  }

  function runPropsForElement(el) {
    const tag = el.tagName;
    const props = {};
    if (tag === 'B' || tag === 'STRONG') props.bold = true;
    if (tag === 'I' || tag === 'EM') props.italic = true;
    if (tag === 'U') props.underline = true;
    if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') props.strike = true;
    if (tag === 'SUP') props.superscript = true;
    if (tag === 'SUB') props.subscript = true;
    if (tag === 'CODE') {
      props.code = true;
      props.size = CODE_HALF_POINTS;
    }
    if (tag === 'MARK') props.highlight = 'yellow';

    if (el.dataset?.studioBold === 'true') props.bold = true;
    if (el.dataset?.studioItalic === 'true') props.italic = true;
    if (el.dataset?.studioUnderline === 'true') props.underline = true;
    if (el.dataset?.studioStrike === 'true') props.strike = true;

    const inlineWeight = String(el.style?.fontWeight || '').toLowerCase();
    const numericWeight = Number.parseInt(inlineWeight, 10);
    if ((Number.isFinite(numericWeight) && numericWeight >= 600) || /bold|bolder/.test(inlineWeight)) {
      props.bold = true;
    }
    if (/italic|oblique/.test(String(el.style?.fontStyle || '').toLowerCase())) {
      props.italic = true;
    }
    const decoration = String(el.style?.textDecoration || '').toLowerCase();
    if (decoration.includes('underline')) props.underline = true;
    if (decoration.includes('line-through')) props.strike = true;

    if (el.classList?.contains('studio-inline-math')) {
      props.code = true;
      props.size = BODY_HALF_POINTS;
    }
    if (el.classList?.contains('studio-task-checkbox')) {
      props.bold = true;
    }
    return props;
  }

  function mergeRunProps(a, b) {
    return { ...a, ...b };
  }

  // ---------------------------------------------------------------------------
  // Image runs
  // ---------------------------------------------------------------------------

  function imageRunXml(imgEl, state) {
    const cached = state.pendingImages?.get(imgEl);
    if (!cached) return '';

    const { relId, widthEmu, heightEmu, fileName, docPrId } = cached;
    const altText = String(imgEl.getAttribute('alt') || imgEl.getAttribute('title') || '').slice(0, 200);

    return `<w:r><w:drawing>
<wp:inline distT="0" distB="0" distL="0" distR="0" ${NS.wp}>
  <wp:extent cx="${widthEmu}" cy="${heightEmu}"/>
  <wp:effectExtent l="0" t="0" r="0" b="0"/>
  <wp:docPr id="${docPrId}" name="${xmlEscape(fileName)}" descr="${xmlEscape(altText)}"/>
  <wp:cNvGraphicFramePr><a:graphicFrameLocks ${NS.a} noChangeAspect="1"/></wp:cNvGraphicFramePr>
  <a:graphic ${NS.a}>
    <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
      <pic:pic ${NS.pic}>
        <pic:nvPicPr>
          <pic:cNvPr id="${docPrId}" name="${xmlEscape(fileName)}"/>
          <pic:cNvPicPr/>
        </pic:nvPicPr>
        <pic:blipFill>
          <a:blip ${NS.r} r:embed="${relId}"/>
          <a:stretch><a:fillRect/></a:stretch>
        </pic:blipFill>
        <pic:spPr>
          <a:xfrm><a:off x="0" y="0"/><a:ext cx="${widthEmu}" cy="${heightEmu}"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
        </pic:spPr>
      </pic:pic>
    </a:graphicData>
  </a:graphic>
</wp:inline>
</w:drawing></w:r>`;
  }

  async function preloadImages(rootElement, state, options) {
    state.pendingImages = new Map();
    const images = Array.from(rootElement.querySelectorAll('img'));
    if (!images.length) return;

    const maxWidthInches = (PAGE.width - PAGE.marginLeft - PAGE.marginRight) / 1440;
    const maxWidthEmu = Math.round(maxWidthInches * 914400);

    for (const img of images) {
      try {
        const result = await fetchImageBytes(img, options);
        if (!result) continue;
        const { bytes, contentType, naturalWidth, naturalHeight } = result;

        let widthPx = img.naturalWidth || img.width || naturalWidth || 600;
        let heightPx = img.naturalHeight || img.height || naturalHeight || 400;

        const aspect = widthPx > 0 ? heightPx / widthPx : 0.66;
        let widthEmu = Math.round((widthPx * 914400) / 96);
        if (widthEmu > maxWidthEmu) widthEmu = maxWidthEmu;
        const heightEmu = Math.max(1, Math.round(widthEmu * aspect));

        state.imageCounter += 1;
        const fileName = `image${state.imageCounter}.${contentType === 'image/jpeg' ? 'jpg' : 'png'}`;
        state.media.push({ fileName, bytes, contentType });
        const relId = state.addRelationship(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
          `media/${fileName}`
        );

        state.pendingImages.set(img, { relId, fileName, widthEmu, heightEmu, docPrId: state.imageCounter });
      } catch (error) {
        console.warn('[Studio Ultimate] Image preload skipped:', error?.message || error);
      }
    }
  }

  async function fetchImageBytes(img, options) {
    const src = img.getAttribute('src') || '';
    if (!src) return null;

    if (src.startsWith('data:')) {
      const match = src.match(/^data:([^;]+);base64,(.*)$/);
      if (!match) return null;
      const contentType = match[1] || 'image/png';
      const bytes = base64ToBytes(match[2]);
      return { bytes, contentType };
    }

    if (!options?.fetchRemoteImages) return null;
    if (!/^https?:/i.test(src)) return null;

    try {
      const response = await fetch(src, { mode: 'cors', credentials: 'omit' });
      if (!response.ok) return null;
      const buffer = await response.arrayBuffer();
      const contentType = response.headers.get('content-type') || 'image/png';
      return { bytes: new Uint8Array(buffer), contentType };
    } catch (_) {
      return null;
    }
  }

  function base64ToBytes(base64) {
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  // ---------------------------------------------------------------------------
  // Block-level rendering
  // ---------------------------------------------------------------------------

  const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'BLOCKQUOTE',
    'PRE', 'UL', 'OL', 'TABLE', 'HR', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'
  ]);

  function paragraphXml({ runs, style, alignment, indent, numId, ilvl, spacingBefore, spacingAfter, contextual }) {
    const pPr = [];
    if (style) pPr.push(`<w:pStyle w:val="${style}"/>`);
    if (numId !== undefined && ilvl !== undefined) {
      pPr.push(`<w:numPr><w:ilvl w:val="${ilvl}"/><w:numId w:val="${numId}"/></w:numPr>`);
    }
    if (indent) pPr.push(`<w:ind w:left="${indent}"/>`);
    if (alignment) pPr.push(`<w:jc w:val="${alignment}"/>`);
    if (contextual) pPr.push('<w:contextualSpacing/>');
    if (spacingBefore !== undefined || spacingAfter !== undefined) {
      const before = spacingBefore !== undefined ? ` w:before="${spacingBefore}"` : '';
      const after = spacingAfter !== undefined ? ` w:after="${spacingAfter}"` : '';
      pPr.push(`<w:spacing${before}${after} w:line="276" w:lineRule="auto"/>`);
    }
    const props = pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : '';
    return `<w:p>${props}${runs.join('')}</w:p>`;
  }

  function alignmentForElement(el) {
    const value = String(el.style?.textAlign || el.getAttribute?.('align') || '').toLowerCase();
    if (value === 'center') return 'center';
    if (value === 'right' || value === 'end') return 'right';
    if (value === 'justify') return 'both';
    return null;
  }

  function inlineRunsForElement(el, baseProps, state) {
    const runs = [];
    el.childNodes.forEach((child) => collectInlineRuns(child, baseProps || {}, state, runs));
    return runs.length ? runs : [runXml('', baseProps || {})];
  }

  function renderBlockTree(node, state, ctx) {
    if (!node) return;

    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.nodeValue?.trim();
      if (text) {
        const runs = [runXml(node.nodeValue, {})];
        state.push(paragraphXml({ runs, alignment: ctx.alignment }));
      }
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;

    // Skip purely structural wrappers we already handled.
    if (tag === 'STYLE' || tag === 'SCRIPT' || tag === 'NOSCRIPT') return;

    if (HEADING_TAGS.has(tag)) {
      renderHeading(node, state, ctx);
      return;
    }

    if (tag === 'P' || tag === 'DIV' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'MAIN' || tag === 'HEADER' || tag === 'FOOTER') {
      renderParagraphBlock(node, state, ctx);
      return;
    }

    if (tag === 'UL' || tag === 'OL') {
      renderList(node, state, ctx, tag === 'OL');
      return;
    }

    if (tag === 'BLOCKQUOTE') {
      renderBlockquote(node, state, ctx);
      return;
    }

    if (tag === 'PRE') {
      renderPre(node, state, ctx);
      return;
    }

    if (tag === 'HR') {
      state.push(`<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="DADCE0"/></w:pBdr></w:pPr></w:p>`);
      return;
    }

    if (tag === 'TABLE') {
      renderTable(node, state, ctx);
      return;
    }

    if (tag === 'BR') {
      state.push('<w:p/>');
      return;
    }

    // Generic fallback: walk children.
    node.childNodes.forEach((child) => renderBlockTree(child, state, ctx));
  }

  function renderHeading(headingEl, state, ctx) {
    const level = Number(headingEl.tagName.substring(1)) || 1;
    const runs = inlineRunsForElement(headingEl, { bold: true, size: HEADING_HALF_POINTS[level] }, state);
    state.headingCounter += 1;
    state.push(paragraphXml({
      runs,
      style: `Heading${level}`,
      alignment: alignmentForElement(headingEl),
      spacingBefore: level <= 2 ? 240 : 160,
      spacingAfter: 80
    }));
  }

  function blockHasOnlyInlineContent(el) {
    return Array.from(el.childNodes).every((child) => {
      if (child.nodeType === Node.TEXT_NODE) return true;
      if (child.nodeType !== Node.ELEMENT_NODE) return true;
      const tag = child.tagName;
      if (BLOCK_TAGS.has(tag)) return false;
      return true;
    });
  }

  function renderParagraphBlock(el, state, ctx) {
    if (blockHasOnlyInlineContent(el)) {
      const runs = inlineRunsForElement(el, {}, state);
      // Skip totally empty paragraphs except for explicit spacers.
      const text = (el.textContent || '').replace(/\u00a0/g, ' ').trim();
      if (!text && !el.querySelector('img')) {
        if (el.classList?.contains('studio-tight-spacer')) {
          state.push('<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="60" w:lineRule="exact"/></w:pPr></w:p>');
        }
        return;
      }
      const isFlowchart = el.classList?.contains('studio-flowchart');
      const isMathBlock = el.classList?.contains('studio-math-block');

      state.push(paragraphXml({
        runs,
        alignment: alignmentForElement(el),
        style: isFlowchart ? 'Flowchart' : isMathBlock ? 'MathBlock' : null,
        indent: ctx.indent,
        numId: ctx.numId,
        ilvl: ctx.ilvl,
        spacingBefore: 0,
        spacingAfter: 80
      }));
      return;
    }

    // Mixed: walk children to keep block ordering intact.
    el.childNodes.forEach((child) => renderBlockTree(child, state, ctx));
  }

  function renderBlockquote(el, state, ctx) {
    const childCtx = { ...ctx, indent: (ctx.indent || 0) + 360, alignment: 'left' };
    Array.from(el.children).forEach((child) => {
      if (BLOCK_TAGS.has(child.tagName)) {
        renderBlockTree(child, state, childCtx);
      } else {
        const runs = inlineRunsForElement(child, { italic: true }, state);
        state.push(paragraphXml({
          runs,
          style: 'Quote',
          indent: childCtx.indent,
          spacingAfter: 80
        }));
      }
    });
    if (!el.children.length) {
      const runs = inlineRunsForElement(el, { italic: true }, state);
      state.push(paragraphXml({ runs, style: 'Quote', indent: childCtx.indent }));
    }
  }

  function renderPre(el, state, ctx) {
    const codeEl = el.querySelector('code') || el;
    const text = codeEl.textContent || '';
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');

    const language = el.getAttribute('data-language') || codeEl.getAttribute?.('data-language') || '';
    if (language) {
      state.push(paragraphXml({
        runs: [runXml(language, { bold: true, size: SMALL_HALF_POINTS, color: '5F6368' })],
        style: 'CodeCaption',
        spacingBefore: 80,
        spacingAfter: 0
      }));
    }

    lines.forEach((line) => {
      const runs = [runXml(line || ' ', { code: true, size: CODE_HALF_POINTS }, { preserveLineBreaks: true })];
      state.push(paragraphXml({
        runs,
        style: 'Code',
        spacingBefore: 0,
        spacingAfter: 0,
        contextual: true
      }));
    });
  }

  // ---------------------------------------------------------------------------
  // Lists
  // ---------------------------------------------------------------------------

  function listNumIdForOL(olEl) {
    const type = String(olEl.getAttribute('type') || '').trim();
    if (type === 'a') return NUM_LOWER_ALPHA;
    if (type === 'A') return NUM_UPPER_ALPHA;
    if (type === 'i') return NUM_LOWER_ROMAN;
    if (type === 'I') return NUM_UPPER_ROMAN;
    return NUM_DECIMAL;
  }

  function renderList(listEl, state, ctx, ordered) {
    const depth = Math.min((ctx.listDepth || 0), MAX_LIST_DEPTH - 1);
    const numId = ordered ? listNumIdForOL(listEl) : NUM_BULLET;

    Array.from(listEl.children).forEach((child) => {
      if (child.tagName !== 'LI') return;
      renderListItem(child, state, { ...ctx, listDepth: depth + 1 }, numId, depth);
    });
  }

  function renderListItem(li, state, ctx, numId, ilvl) {
    const inlineContainer = document.createElement('div');
    const blockChildren = [];

    Array.from(li.childNodes).forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE && (node.tagName === 'UL' || node.tagName === 'OL')) {
        blockChildren.push(node);
      } else if (node.nodeType === Node.ELEMENT_NODE && BLOCK_TAGS.has(node.tagName) && node.tagName !== 'BR') {
        blockChildren.push(node);
      } else {
        inlineContainer.appendChild(node.cloneNode(true));
      }
    });

    const inlineRuns = inlineRunsForElement(inlineContainer, {}, state);
    state.push(paragraphXml({
      runs: inlineRuns,
      numId,
      ilvl,
      spacingBefore: 0,
      spacingAfter: 40,
      contextual: true
    }));

    blockChildren.forEach((child) => {
      if (child.tagName === 'UL') renderList(child, state, ctx, false);
      else if (child.tagName === 'OL') renderList(child, state, ctx, true);
      else renderBlockTree(child, state, ctx);
    });
  }

  // ---------------------------------------------------------------------------
  // Tables
  // ---------------------------------------------------------------------------

  function renderTable(tableEl, state, ctx) {
    const rows = Array.from(tableEl.querySelectorAll('tr'));
    if (!rows.length) return;

    const columnCount = rows.reduce((max, row) => {
      const span = Array.from(row.children).reduce((sum, cell) => sum + Number(cell.getAttribute('colspan') || 1), 0);
      return Math.max(max, span);
    }, 1);

    const usableTwips = PAGE.width - PAGE.marginLeft - PAGE.marginRight;
    const colWidth = Math.floor(usableTwips / columnCount);

    const grid = `<w:tblGrid>${Array.from({ length: columnCount }, () => `<w:gridCol w:w="${colWidth}"/>`).join('')}</w:tblGrid>`;

    const tblPr = `<w:tblPr>
<w:tblStyle w:val="StudioTable"/>
<w:tblW w:w="${usableTwips}" w:type="dxa"/>
<w:tblBorders>
  <w:top w:val="single" w:sz="4" w:color="DADCE0"/>
  <w:left w:val="single" w:sz="4" w:color="DADCE0"/>
  <w:bottom w:val="single" w:sz="4" w:color="DADCE0"/>
  <w:right w:val="single" w:sz="4" w:color="DADCE0"/>
  <w:insideH w:val="single" w:sz="4" w:color="DADCE0"/>
  <w:insideV w:val="single" w:sz="4" w:color="DADCE0"/>
</w:tblBorders>
<w:tblLayout w:type="fixed"/>
<w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tblCellMar>
</w:tblPr>`;

    const rowsXml = rows.map((row) => renderTableRow(row, columnCount, colWidth, state, ctx)).join('');
    state.push(`<w:tbl>${tblPr}${grid}${rowsXml}</w:tbl>`);
    // Spacer paragraph after the table to avoid Word merging it with the next block.
    state.push('<w:p/>');
  }

  function renderTableRow(rowEl, columnCount, colWidth, state, ctx) {
    const cells = Array.from(rowEl.children).filter((child) => child.tagName === 'TH' || child.tagName === 'TD');
    const isHeader = cells.every((cell) => cell.tagName === 'TH') || rowEl.parentElement?.tagName === 'THEAD';

    const cellsXml = cells.map((cell) => {
      const span = Math.min(columnCount, Number(cell.getAttribute('colspan') || 1));
      const width = colWidth * span;
      const align = alignmentForElement(cell) || cell.dataset?.studioAlign || 'left';

      const inlineContainer = document.createElement('div');
      Array.from(cell.childNodes).forEach((child) => inlineContainer.appendChild(child.cloneNode(true)));
      const cellRuns = inlineRunsForElement(inlineContainer, isHeader ? { bold: true } : {}, state);

      const tcPr = [
        `<w:tcW w:w="${width}" w:type="dxa"/>`,
        span > 1 ? `<w:gridSpan w:val="${span}"/>` : '',
        '<w:tcMar><w:top w:w="40" w:type="dxa"/><w:left w:w="80" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="80" w:type="dxa"/></w:tcMar>',
        '<w:vAlign w:val="top"/>'
      ].filter(Boolean).join('');

      const para = paragraphXml({
        runs: cellRuns,
        alignment: align === 'left' ? null : align,
        spacingBefore: 0,
        spacingAfter: 0,
        contextual: true
      });

      return `<w:tc><w:tcPr>${tcPr}</w:tcPr>${para}</w:tc>`;
    }).join('');

    const trPr = isHeader ? '<w:trPr><w:tblHeader/></w:trPr>' : '';
    return `<w:tr>${trPr}${cellsXml}</w:tr>`;
  }

  // ---------------------------------------------------------------------------
  // Hyperlink fix-up: collectInlineRuns wraps hyperlink content with raw runs.
  // Word requires r:id on the <w:hyperlink> wrapper; the runs inside should
  // omit any conflicting properties. We already emit clean runs above, so the
  // placeholder is a no-op here — kept for future extension.
  // ---------------------------------------------------------------------------

  // ---------------------------------------------------------------------------
  // Document parts
  // ---------------------------------------------------------------------------

  function buildDocumentXml(state) {
    const body = state.bodyXml.join('');
    const sectPr = `<w:sectPr>
<w:pgSz w:w="${PAGE.width}" w:h="${PAGE.height}"/>
<w:pgMar w:top="${PAGE.marginTop}" w:right="${PAGE.marginRight}" w:bottom="${PAGE.marginBottom}" w:left="${PAGE.marginLeft}" w:header="720" w:footer="720" w:gutter="0"/>
<w:cols w:space="720"/>
<w:docGrid w:linePitch="360"/>
</w:sectPr>`;
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS.w} ${NS.r} ${NS.wp} ${NS.a} ${NS.pic}>
<w:body>${body}${sectPr}</w:body>
</w:document>`;
  }

  function buildStylesXml() {
    const heading = (level) => `<w:style w:type="paragraph" w:styleId="Heading${level}">
<w:name w:val="heading ${level}"/>
<w:basedOn w:val="Normal"/>
<w:next w:val="Normal"/>
<w:uiPriority w:val="${9 + level}"/>
<w:qFormat/>
<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${level <= 2 ? 240 : 160}" w:after="80"/><w:outlineLvl w:val="${level - 1}"/></w:pPr>
<w:rPr><w:rFonts w:ascii="Comfortaa" w:hAnsi="Comfortaa"/><w:b/><w:bCs/><w:sz w:val="${HEADING_HALF_POINTS[level]}"/><w:szCs w:val="${HEADING_HALF_POINTS[level]}"/><w:color w:val="202124"/></w:rPr>
</w:style>`;

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${NS.w}>
<w:docDefaults>
  <w:rPrDefault><w:rPr><w:rFonts w:ascii="Comfortaa" w:hAnsi="Comfortaa" w:cs="Arial"/><w:sz w:val="${BODY_HALF_POINTS}"/><w:szCs w:val="${BODY_HALF_POINTS}"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>
  <w:pPrDefault><w:pPr><w:spacing w:after="80" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
</w:docDefaults>
<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/><w:qFormat/></w:style>
${[1,2,3,4,5,6].map(heading).join('\n')}
<w:style w:type="paragraph" w:styleId="Quote">
<w:name w:val="Quote"/><w:basedOn w:val="Normal"/>
<w:pPr><w:ind w:left="360"/><w:spacing w:before="80" w:after="80"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="6" w:color="DADCE0"/></w:pBdr></w:pPr>
<w:rPr><w:i/><w:iCs/><w:color w:val="3C4043"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Code">
<w:name w:val="Code Block"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:before="0" w:after="0" w:line="260" w:lineRule="auto"/><w:pBdr><w:left w:val="single" w:sz="18" w:space="6" w:color="DADCE0"/></w:pBdr><w:ind w:left="240"/></w:pPr>
<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="${CODE_HALF_POINTS}"/><w:szCs w:val="${CODE_HALF_POINTS}"/><w:color w:val="3C4043"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="CodeCaption">
<w:name w:val="Code Caption"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:before="160" w:after="0"/></w:pPr>
<w:rPr><w:b/><w:color w:val="5F6368"/><w:sz w:val="${SMALL_HALF_POINTS}"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Flowchart">
<w:name w:val="Flowchart"/><w:basedOn w:val="Normal"/>
<w:pPr><w:spacing w:before="120" w:after="120"/><w:pBdr><w:top w:val="single" w:sz="4" w:color="DADCE0"/><w:left w:val="single" w:sz="4" w:color="DADCE0"/><w:bottom w:val="single" w:sz="4" w:color="DADCE0"/><w:right w:val="single" w:sz="4" w:color="DADCE0"/></w:pBdr><w:ind w:left="120" w:right="120"/></w:pPr>
</w:style>
<w:style w:type="paragraph" w:styleId="MathBlock">
<w:name w:val="Math Block"/><w:basedOn w:val="Code"/>
<w:pPr><w:spacing w:before="120" w:after="120"/></w:pPr>
</w:style>
<w:style w:type="table" w:styleId="StudioTable" w:default="1">
<w:name w:val="Studio Table"/>
<w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4" w:color="DADCE0"/><w:left w:val="single" w:sz="4" w:color="DADCE0"/><w:bottom w:val="single" w:sz="4" w:color="DADCE0"/><w:right w:val="single" w:sz="4" w:color="DADCE0"/><w:insideH w:val="single" w:sz="4" w:color="DADCE0"/><w:insideV w:val="single" w:sz="4" w:color="DADCE0"/></w:tblBorders></w:tblPr>
</w:style>
<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1A73E8"/><w:u w:val="single"/></w:rPr></w:style>
</w:styles>`;
  }

  function buildNumberingXml() {
    const lvl = (i, format, text, leftIndent) => {
      const fixedText = text.replace(/&/g, '&amp;');
      return `<w:lvl w:ilvl="${i}">
<w:start w:val="1"/>
<w:numFmt w:val="${format}"/>
<w:lvlText w:val="${fixedText}"/>
<w:lvlJc w:val="left"/>
<w:pPr><w:ind w:left="${leftIndent}" w:hanging="360"/></w:pPr>
<w:rPr><w:rFonts w:hint="default"/></w:rPr>
</w:lvl>`;
    };

    const bulletGlyphs = ['•', '◦', '▪', '•', '◦', '▪'];
    const bulletAbstract = `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>
${Array.from({ length: MAX_LIST_DEPTH }, (_, i) => lvl(i, 'bullet', bulletGlyphs[i] || '•', 360 + i * 360)).join('')}
</w:abstractNum>`;

    const decimalAbstract = `<w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>
${Array.from({ length: MAX_LIST_DEPTH }, (_, i) => lvl(i, 'decimal', `%${i + 1}.`, 360 + i * 360)).join('')}
</w:abstractNum>`;

    const lowerAlphaAbstract = `<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="hybridMultilevel"/>
${Array.from({ length: MAX_LIST_DEPTH }, (_, i) => lvl(i, 'lowerLetter', `%${i + 1}.`, 360 + i * 360)).join('')}
</w:abstractNum>`;

    const upperAlphaAbstract = `<w:abstractNum w:abstractNumId="3"><w:multiLevelType w:val="hybridMultilevel"/>
${Array.from({ length: MAX_LIST_DEPTH }, (_, i) => lvl(i, 'upperLetter', `%${i + 1}.`, 360 + i * 360)).join('')}
</w:abstractNum>`;

    const lowerRomanAbstract = `<w:abstractNum w:abstractNumId="4"><w:multiLevelType w:val="hybridMultilevel"/>
${Array.from({ length: MAX_LIST_DEPTH }, (_, i) => lvl(i, 'lowerRoman', `%${i + 1}.`, 360 + i * 360)).join('')}
</w:abstractNum>`;

    const upperRomanAbstract = `<w:abstractNum w:abstractNumId="5"><w:multiLevelType w:val="hybridMultilevel"/>
${Array.from({ length: MAX_LIST_DEPTH }, (_, i) => lvl(i, 'upperRoman', `%${i + 1}.`, 360 + i * 360)).join('')}
</w:abstractNum>`;

    const numEntries = `
<w:num w:numId="${NUM_BULLET}"><w:abstractNumId w:val="0"/></w:num>
<w:num w:numId="${NUM_DECIMAL}"><w:abstractNumId w:val="1"/></w:num>
<w:num w:numId="${NUM_LOWER_ALPHA}"><w:abstractNumId w:val="2"/></w:num>
<w:num w:numId="${NUM_UPPER_ALPHA}"><w:abstractNumId w:val="3"/></w:num>
<w:num w:numId="${NUM_LOWER_ROMAN}"><w:abstractNumId w:val="4"/></w:num>
<w:num w:numId="${NUM_UPPER_ROMAN}"><w:abstractNumId w:val="5"/></w:num>
`;

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering ${NS.w}>
${bulletAbstract}
${decimalAbstract}
${lowerAlphaAbstract}
${upperAlphaAbstract}
${lowerRomanAbstract}
${upperRomanAbstract}
${numEntries}
</w:numbering>`;
  }

  function buildSettingsXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings ${NS.w}>
<w:zoom w:percent="100"/>
<w:defaultTabStop w:val="720"/>
<w:characterSpacingControl w:val="doNotCompress"/>
<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>
</w:settings>`;
  }

  function buildContentTypesXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types ${NS.contentTypes}>
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Default Extension="jpg" ContentType="image/jpeg"/>
<Default Extension="jpeg" ContentType="image/jpeg"/>
<Default Extension="gif" ContentType="image/gif"/>
<Default Extension="svg" ContentType="image/svg+xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>`;
  }

  function buildRootRelsXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships ${NS.rels}>
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>`;
  }

  function buildDocumentRelsXml(state) {
    const baseRels = [
      `<Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
      `<Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>`,
      `<Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>`
    ];
    const dynamic = state.relationships.map((rel) => {
      const mode = rel.targetMode ? ` TargetMode="${rel.targetMode}"` : '';
      return `<Relationship Id="${rel.id}" Type="${rel.type}" Target="${xmlEscape(rel.target)}"${mode}/>`;
    });
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships ${NS.rels}>
${baseRels.join('\n')}
${dynamic.join('\n')}
</Relationships>`;
  }

  function buildCorePropsXml(meta) {
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${xmlEscape(meta.title || 'Studio Ultimate Export')}</dc:title>
<dc:creator>${xmlEscape(meta.creator || 'Studio Ultimate')}</dc:creator>
<cp:lastModifiedBy>${xmlEscape(meta.creator || 'Studio Ultimate')}</cp:lastModifiedBy>
<dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created>
<dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified>
</cp:coreProperties>`;
  }

  function buildAppPropsXml() {
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
<Application>Studio Ultimate</Application>
<AppVersion>6.0</AppVersion>
</Properties>`;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  /**
   * Build a DOCX Blob from a semantic HTML element.
   *
   * @param {HTMLElement} rootElement - The semantic HTML produced by content.js.
   * @param {object} [options]
   * @param {string} [options.title] - Document title.
   * @param {string} [options.creator] - Author metadata.
   * @param {boolean} [options.fetchRemoteImages=false] - When true, attempts to
   *    fetch https:// images and inline them. Off by default to avoid CORS blocks.
   * @returns {Promise<Blob>}
   */
  async function fromHtmlElement(rootElement, options = {}) {
    if (!rootElement) throw new Error('No source element supplied to DOCX builder.');

    const state = new DocxState();
    await preloadImages(rootElement, state, { fetchRemoteImages: Boolean(options.fetchRemoteImages) });

    const ctx = { listDepth: 0 };
    Array.from(rootElement.childNodes).forEach((child) => renderBlockTree(child, state, ctx));

    if (!state.bodyXml.length) {
      state.push('<w:p/>');
    }

    const documentXml = buildDocumentXml(state);
    const stylesXml = buildStylesXml();
    const numberingXml = buildNumberingXml();
    const settingsXml = buildSettingsXml();
    const contentTypesXml = buildContentTypesXml();
    const rootRelsXml = buildRootRelsXml();
    const documentRelsXml = buildDocumentRelsXml(state);
    const coreXml = buildCorePropsXml({ title: options.title, creator: options.creator });
    const appXml = buildAppPropsXml();

    const zip = globalScope.StudioZip.create();
    await zip.addText('[Content_Types].xml', contentTypesXml);
    await zip.addText('_rels/.rels', rootRelsXml);
    await zip.addText('word/document.xml', documentXml);
    await zip.addText('word/styles.xml', stylesXml);
    await zip.addText('word/numbering.xml', numberingXml);
    await zip.addText('word/settings.xml', settingsXml);
    await zip.addText('word/_rels/document.xml.rels', documentRelsXml);
    await zip.addText('docProps/core.xml', coreXml);
    await zip.addText('docProps/app.xml', appXml);

    for (const media of state.media) {
      await zip.addBytes(`word/media/${media.fileName}`, media.bytes);
    }

    return zip.toBlob(MIME_DOCX);
  }

  /**
   * Build a DOCX Blob from an HTML string. Internally parses with DOMParser.
   */
  async function fromHtmlString(htmlString, options = {}) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(htmlString || ''), 'text/html');
    const root = doc.body || doc.documentElement;
    return fromHtmlElement(root, options);
  }

  globalScope.StudioDocx = { fromHtmlElement, fromHtmlString };
}(typeof window !== 'undefined' ? window : globalThis));
