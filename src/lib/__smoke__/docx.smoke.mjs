#!/usr/bin/env node
/**
 * DOCX writer smoke test (Node-runnable, NOT bundled).
 *
 * Builds a fixture docmodel that exercises every block type the writer
 * emits (except images, which require live network), serializes it through
 * `buildDocxBlob`, and asserts:
 *
 *   1. The resulting bytes start with the ZIP local-file magic 'PK\x03\x04'.
 *   2. Unzipping in-memory finds 'word/document.xml' and 'word/numbering.xml'.
 *   3. The document.xml contains a heading text, a table marker, a numbering
 *      reference, a hyperlink, a bold run, and an italic run.
 *
 * Prints PASS or FAIL: <reason> and exits 0 / 1 accordingly.
 */

import {
  heading,
  paragraph,
  bulletList,
  codeBlock,
  quote,
  table,
  horizontalRule,
  mathBlock,
  text as runText,
  validateDocument,
} from '../docmodel.js';
import { buildDocxBlob } from '../docx-writer.js';
import JSZip from 'jszip';

function fail(msg) {
  console.log(`FAIL: ${msg}`);
  process.exit(1);
}

function assert(cond, msg) {
  if (!cond) fail(msg);
}

async function main() {
  const fixture = {
    blocks: [
      heading(1, [runText('Studio Ultimate DOCX Smoke')]),
      paragraph([
        runText('This is '),
        runText('bold', { bold: true }),
        runText(' content for verification.'),
      ]),
      paragraph([
        runText('Visit '),
        runText('OpenRouter', { italic: true, link: 'https://openrouter.ai' }),
        runText(' for routing.'),
      ]),
      table({
        rows: [
          [{ runs: [runText('Header A')], alignment: 'center' }, { runs: [runText('Header B')], alignment: 'center' }],
          [{ runs: [runText('cell-a1')], alignment: 'center' }, { runs: [runText('cell-b1')], alignment: 'center' }],
        ],
        header: true,
      }),
      bulletList({
        ordered: false,
        items: [
          { runs: [runText('first bullet')] },
          {
            runs: [runText('second bullet with nested')],
            sublist: bulletList({
              ordered: true,
              items: [
                { runs: [runText('nested ordered one')] },
                { runs: [runText('nested ordered two')] },
              ],
            }),
          },
          { runs: [runText('third bullet')] },
        ],
      }),
      codeBlock("function hello() {\n  return 'world';\n}", 'js'),
      quote([paragraph([runText('A pithy quotation.')])]),
      horizontalRule(),
      mathBlock('E = mc^2'),
    ],
  };

  validateDocument(fixture);

  const buffer = await buildDocxBlob(fixture, { title: 'Smoke Test' });
  if (!buffer || typeof buffer.length !== 'number') {
    fail(`buildDocxBlob returned unexpected value: ${typeof buffer}`);
  }
  assert(buffer.length > 500, `docx buffer too small: ${buffer.length} bytes`);

  const magic = Buffer.from(buffer.slice(0, 4));
  assert(
    magic[0] === 0x50 && magic[1] === 0x4b && magic[2] === 0x03 && magic[3] === 0x04,
    `expected ZIP magic PK\\x03\\x04; got ${[...magic].map((b) => b.toString(16)).join(' ')}`,
  );

  const zip = await JSZip.loadAsync(buffer);
  const documentEntry = zip.file('word/document.xml');
  assert(documentEntry, 'word/document.xml missing from docx');
  const numberingEntry = zip.file('word/numbering.xml');
  assert(numberingEntry, 'word/numbering.xml missing from docx');

  const documentXml = await documentEntry.async('string');

  const expectations = [
    ['heading text', 'Studio Ultimate DOCX Smoke'],
    ['table tag', '<w:tbl'],
    ['numPr tag', '<w:numPr'],
    ['hyperlink tag', '<w:hyperlink'],
    ['bold tag', '<w:b/>'],
    ['italic tag', '<w:i/>'],
  ];
  for (const [label, needle] of expectations) {
    if (!documentXml.includes(needle)) {
      fail(`document.xml missing ${label} (looking for "${needle}")`);
    }
  }

  console.log(`[smoke] docx ok (${buffer.length} bytes, ${Object.keys(zip.files).length} parts)`);
  console.log('PASS');
}

main().catch((err) => {
  fail(`smoke threw: ${err?.stack || err?.message || err}`);
});
