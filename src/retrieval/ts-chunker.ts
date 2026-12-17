import { parseFragment } from 'parse5';
import Parser from 'tree-sitter';
import TSLangs from 'tree-sitter-typescript';

export type Chunk = {
  symbol: string;
  startLine: number;
  endLine: number;
  body: string;
};

const parser = new Parser();
parser.setLanguage((TSLangs as any).typescript);

const CHUNK_TYPES = new Set([
  'class_declaration',
  'abstract_class_declaration',
  'method_definition',
  'public_field_declaration',
  'function_declaration',
  'interface_declaration',
  'type_alias_declaration',
  'enum_declaration'
]);

const MAX_LINES = 80;
const KEY_ATTRS = ['matcolumndef', 'formcontrolname', 'ngmodel', 'mat-sort-header', 'id', 'name'];

export function chunkTs(source: string): Chunk[] {
  const out: Chunk[] = [];
  const walk = (node: any, className?: string) => {
    const isClass = node.type === 'class_declaration' || node.type === 'abstract_class_declaration';

    if (isClass || CHUNK_TYPES.has(node.type)) {
      const name = node.childForFieldName('name')?.text ?? '(anonymous)';
      const symbol = className && !isClass ? `${className}.${name}` : name;

      out.push({
        symbol,
        startLine: node.startPosition.row + 1,
        endLine: node.endPosition.row + 1,
        body: node.text
      });

      if (isClass) {
        for (const c of node.namedChildren) {
          walk(c, name);
        }

        return;
      }

      if (node.type === 'interface_declaration') {
        return;
      }
    }

    for (const c of node.namedChildren) {
      walk(c, className);
    }
  };

  walk(parser.parse(source).rootNode);

  return out;
}

function label(node: any): string {
  const attrs: {
    name: string;
    value: string;
  }[] = node.attrs ?? [];

  const key = KEY_ATTRS.map((k) => attrs.find((a) => a.name.toLowerCase() === k)).find(Boolean);

  return key ? `${node.tagName}[${key.name}=${key.value}]` : node.tagName;
}

export function chunkHtml(source: string): Chunk[] {
  const lines = source.split(/\r?\n/);
  const out: Chunk[] = [];

  const emit = (node: any) => {
    const loc = node.sourceCodeLocation;

    if (!loc) {
      return;
    }

    const startLine = loc.startLine;
    const endLine = loc.endLine ?? loc.startLine;

    out.push({
      symbol: label(node),
      startLine,
      endLine,
      body: lines.slice(startLine - 1, endLine).join('\n')
    });
  };

  const walk = (node: any) => {
    for (const child of node.childNodes ?? []) {
      if (child.nodeName === '#text' || child.nodeName === '#comment') {
        continue;
      }

      const loc = child.sourceCodeLocation;

      if (!loc) {
        continue;
      }

      const span = (loc.endLine ?? loc.startLine) - loc.startLine + 1;

      if (span <= MAX_LINES) {
        emit(child);
        continue;
      }

      const before = out.length;
      walk(child);

      // No elemental children - we don't lose coverage
      if (out.length === before) {
        emit(child);
      }
    }
  };

  walk(parseFragment(source, { sourceCodeLocationInfo: true }));

  return out;
}

export function indexable(path: string, body: string): string {
  return path.endsWith('.html') ? indexableHtml(body) : indexableText(body);
}

export function indexableHtml(source: string): string {
  return source.replace(/<!--[\s\S]*?-->/g, '').replace(/\./g, ' ');
}

/**
 * Indexing the normalized text, the body and line numbers remain unchanged.
 *
 * Do not remove comments before chunking - positions will shift and citations will break.
 */
export function indexableText(source: string): string {
  return stripComments(source).replace(/\./g, ' ');
}

export function stripComments(source: string): string {
  const tree = parser.parse(source);
  const ranges: [number, number][] = [];

  const walk = (n: any) => {
    if (n.type === 'comment') {
      ranges.push([n.startIndex, n.endIndex]);
    }

    for (const c of n.namedChildren) {
      walk(c);
    }
  };

  walk(tree.rootNode);
  let out = source;

  for (const [s, e] of ranges.reverse()) {
    out = out.slice(0, s) + out.slice(e);
  }

  return out;
}

/**
 * Removes the common leading indentation from a chunk body.
 *
 * The first line is left untouched on purpose: tree-sitter's `node.text` starts
 * at the node position, not at the line start, so it already has no indent.
 * Including it would make the minimum zero and turn this into a no-op.
 *
 * Line count is preserved - only leading whitespace is removed - so `startLine`
 * and `endLine` remain valid for citations. Applied at prompt assembly time,
 * never at ingest: stored bodies must stay faithful to the source.
 *
 * @param body - Chunk body as stored in `client_chunks.body`.
 * @returns Dedented body, or the input unchanged when there is nothing to strip.
 */
export function dedent(body: string): string {
  const lines = body.split('\n');

  if (lines.length < 2) {
    return body;
  }

  const rest = lines.slice(1).filter((l) => l.trim() !== '');

  if (!rest.length) {
    return body;
  }

  const min = Math.min(...rest.map((l) => l.match(/^[ \t]*/)![0].length));

  if (!min) {
    return body;
  }

  return [lines[0], ...lines.slice(1).map((l) => l.slice(min))].join('\n');
}
