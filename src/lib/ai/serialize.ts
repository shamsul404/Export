/**
 * Deterministic block <-> markdown serializer.
 *
 * The pipeline feeds a markdown serialization of the structured blocks to
 * the AI provider so the model can edit a familiar text format. The output
 * is then parsed back into blocks via `marked.lexer` + `markdownTokensToBlocks`
 * (see `markdownToBlocks.ts`), which runs without a DOM so it's safe to
 * call from the MV3 service worker.
 *
 * The serializer is intentionally lossless for headings, paragraphs, lists,
 * fenced code with a language tag, blockquotes, and inline links / formatting.
 * Tables and images degrade to a text representation; the AI is allowed to
 * remove or rewrite them.
 */

import type {
  CodeBlock,
  HeadingBlock,
  ImageBlock,
  ListBlock,
  ParagraphBlock,
  QuoteBlock,
  Run,
  StructuredBlock,
  TableBlock,
} from '@/lib/types';

/** Serialize `blocks` to a GFM-flavored markdown string. */
export function blocksToMarkdown(blocks: StructuredBlock[]): string {
  const out: string[] = [];
  for (const block of blocks) {
    out.push(serializeBlock(block, 0));
  }
  return out.filter((s) => s.length > 0).join('\n\n');
}

function serializeBlock(block: StructuredBlock, indent: number): string {
  switch (block.type) {
    case 'heading':
      return serializeHeading(block);
    case 'paragraph':
      return serializeParagraph(block);
    case 'list':
      return serializeList(block, indent);
    case 'code':
      return serializeCode(block);
    case 'quote':
      return serializeQuote(block);
    case 'table':
      return serializeTable(block);
    case 'image':
      return serializeImage(block);
    case 'hr':
      return '---';
  }
}

function serializeHeading(block: HeadingBlock): string {
  const hashes = '#'.repeat(block.level);
  return `${hashes} ${block.text.trim()}`;
}

function serializeParagraph(block: ParagraphBlock): string {
  return runsToMarkdown(block.runs).trim();
}

function serializeList(block: ListBlock, indent: number): string {
  const lines: string[] = [];
  const pad = '  '.repeat(indent);
  block.items.forEach((item, idx) => {
    const marker = block.ordered ? `${idx + 1}.` : '-';
    const parts = item.map((b) => serializeBlock(b, indent + 1));
    const head = parts[0] ?? '';
    const headSingle = head.split('\n').join(`\n${pad}  `);
    lines.push(`${pad}${marker} ${headSingle}`);
    for (let i = 1; i < parts.length; i += 1) {
      const cont = parts[i];
      if (cont.startsWith(' '.repeat(2)) || cont.startsWith('-') || /^\d/.test(cont)) {
        lines.push(cont);
      } else {
        lines.push(`${pad}  ${cont.split('\n').join(`\n${pad}  `)}`);
      }
    }
  });
  return lines.join('\n');
}

function serializeCode(block: CodeBlock): string {
  const lang = block.lang ?? '';
  return '```' + lang + '\n' + block.code.replace(/\r\n/g, '\n') + '\n```';
}

function serializeQuote(block: QuoteBlock): string {
  const inner = block.blocks.map((b) => serializeBlock(b, 0)).join('\n\n');
  return inner
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

function serializeTable(block: TableBlock): string {
  if (block.rows.length === 0) return '';
  const cellWidth = (cell: Run[]): string => runsToMarkdown(cell).replace(/\|/g, '\\|').trim();
  const rows = block.rows.map((row) => row.map(cellWidth));
  const header = rows[0];
  const sep = header.map(() => '---');
  const rest = rows.slice(1);
  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${sep.join(' | ')} |`,
    ...rest.map((row) => `| ${row.join(' | ')} |`),
  ];
  return lines.join('\n');
}

function serializeImage(block: ImageBlock): string {
  const alt = (block.alt ?? '').replace(/[[\]]/g, ' ');
  return `![${alt}](${block.src})`;
}

function runsToMarkdown(runs: Run[]): string {
  return runs.map(runToMarkdown).join('');
}

function runToMarkdown(run: Run): string {
  let text = run.text;
  if (run.code) text = '`' + text.replace(/`/g, '\\`') + '`';
  if (run.bold && run.italic) text = `***${text}***`;
  else if (run.bold) text = `**${text}**`;
  else if (run.italic) text = `*${text}*`;
  if (run.strike) text = `~~${text}~~`;
  if (run.link) text = `[${text}](${run.link})`;
  return text;
}

/** Truncate a markdown string to at most `maxChars`, with a labeled marker. */
export function truncateForModel(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input;
  const head = input.slice(0, maxChars);
  return `${head}\n\n[truncated: original length ${input.length} chars]`;
}
