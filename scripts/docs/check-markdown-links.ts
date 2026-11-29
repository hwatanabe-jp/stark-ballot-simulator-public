#!/usr/bin/env tsx
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXCLUDED_DIRECTORIES = new Set([
  '.git',
  '.lake',
  '.next',
  '.tmp',
  'dist',
  'node_modules',
  'out',
  'playwright-report',
  'target',
  'test-results',
]);

interface MarkdownReference {
  destination: string;
  line: number;
}

interface MarkdownLinkProblem {
  sourcePath: string;
  line: number;
  destination: string;
  reason: 'outside-root' | 'missing-target' | 'missing-anchor' | 'missing-reference';
}

function compareText(left: string, right: string): number {
  return left.localeCompare(right, 'en');
}

function toRepoPath(root: string, absolutePath: string): string {
  return path.relative(root, absolutePath).split(path.sep).join('/');
}

function shouldSkipDirectory(root: string, absolutePath: string): boolean {
  const relativePath = toRepoPath(root, absolutePath);
  if (relativePath === 'public-book/book' || relativePath === 'docs/archive') {
    return true;
  }
  return relativePath.split('/').some((segment) => EXCLUDED_DIRECTORIES.has(segment));
}

function collectMarkdownFiles(root: string): string[] {
  const files: string[] = [];

  function visit(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolutePath = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!shouldSkipDirectory(root, absolutePath)) {
          visit(absolutePath);
        }
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        files.push(absolutePath);
      }
    }
  }

  visit(root);
  return files.sort(compareText);
}

function lineNumberAt(text: string, index: number): number {
  let line = 1;
  for (let offset = 0; offset < index; offset += 1) {
    if (text[offset] === '\n') {
      line += 1;
    }
  }
  return line;
}

function parseDestination(rawDestination: string): string {
  const trimmed = rawDestination.trim();
  if (trimmed.startsWith('<')) {
    const closingBracket = trimmed.indexOf('>');
    return closingBracket >= 0 ? trimmed.slice(1, closingBracket) : trimmed;
  }
  const titleStart = trimmed.search(/\s+["']/);
  return titleStart >= 0 ? trimmed.slice(0, titleStart) : trimmed;
}

function maskMarkdownRange(text: string): string {
  return text.replace(/[^\r\n]/g, ' ');
}

function maskIgnoredMarkdown(markdown: string): string {
  let insideFence: { marker: '`' | '~'; length: number } | undefined;
  const withoutFences = markdown
    .split(/(?<=\n)/)
    .map((line) => {
      const fence = line.match(/^\s*(`{3,}|~{3,})/);
      if (insideFence === undefined && fence?.[1]) {
        insideFence = {
          marker: fence[1][0] as '`' | '~',
          length: fence[1].length,
        };
        return maskMarkdownRange(line);
      }
      if (insideFence !== undefined) {
        const closingFence = new RegExp(`^\\s*${insideFence.marker}{${insideFence.length},}\\s*$`);
        const masked = maskMarkdownRange(line);
        if (closingFence.test(line.trimEnd())) {
          insideFence = undefined;
        }
        return masked;
      }
      return line;
    })
    .join('');

  return withoutFences
    .replace(/<!--[\s\S]*?(?:-->|$)/g, maskMarkdownRange)
    .replace(/(`+)[^\r\n]*?\1/g, maskMarkdownRange);
}

function normalizeReferenceLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLocaleLowerCase('en');
}

function collectMissingReferenceDefinitions(markdown: string): MarkdownReference[] {
  const definitions = new Set<string>();
  for (const match of markdown.matchAll(/^\s*\[([^\]]+)\]:\s*\S+/gm)) {
    const label = match[1];
    if (label !== undefined) {
      definitions.add(normalizeReferenceLabel(label));
    }
  }

  const missing: MarkdownReference[] = [];
  for (const match of markdown.matchAll(/!?\[([^\]]+)\]\[([^\]]*)\]/g)) {
    const linkText = match[1];
    const explicitLabel = match[2];
    if (linkText === undefined || explicitLabel === undefined) {
      continue;
    }
    const label = normalizeReferenceLabel(explicitLabel || linkText);
    if (!definitions.has(label)) {
      missing.push({
        destination: `[${explicitLabel || linkText}]`,
        line: lineNumberAt(markdown, match.index),
      });
    }
  }
  return missing;
}

function collectMarkdownReferences(markdown: string): MarkdownReference[] {
  const references: MarkdownReference[] = [];
  const patterns = [
    /!?\[[^\]]*\]\(\s*(<[^>\n]+>|(?:\\.|[^()\n]|\([^()\n]*\))+)\)/g,
    /^\s*\[[^\]]+\]:\s*(\S+)/gm,
    /\bhref=["']([^"']+)["']/g,
  ];

  for (const pattern of patterns) {
    for (const match of markdown.matchAll(pattern)) {
      const rawDestination = match[1];
      if (rawDestination === undefined) {
        continue;
      }
      references.push({
        destination: parseDestination(rawDestination),
        line: lineNumberAt(markdown, match.index),
      });
    }
  }

  return references;
}

function decodeLinkComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function normalizeHeadingAnchor(heading: string): string {
  return heading
    .replace(/<[^>]*>/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*~]/g, '')
    .trim()
    .toLocaleLowerCase('en')
    .replace(/[^\p{Letter}\p{Number}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

function appendLineAnchors(line: string, anchors: Set<string>, headingCounts: Map<string, number>): void {
  const heading = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/)?.[1];
  if (heading !== undefined) {
    const baseAnchor = normalizeHeadingAnchor(heading);
    const duplicateCount = headingCounts.get(baseAnchor) ?? 0;
    headingCounts.set(baseAnchor, duplicateCount + 1);
    anchors.add(duplicateCount === 0 ? baseAnchor : `${baseAnchor}-${duplicateCount}`);
  }

  for (const match of line.matchAll(/\bid=["']([^"']+)["']/g)) {
    const explicitId = match[1];
    if (explicitId !== undefined) {
      anchors.add(explicitId);
    }
  }
}

function collectMarkdownAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const headingCounts = new Map<string, number>();
  let insideFence = false;

  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      insideFence = !insideFence;
      continue;
    }
    if (insideFence) {
      continue;
    }

    appendLineAnchors(line, anchors, headingCounts);
  }

  return anchors;
}

function isExternalDestination(destination: string): boolean {
  return (
    destination.length === 0 ||
    destination.startsWith('/') ||
    destination.startsWith('//') ||
    /^[A-Za-z][A-Za-z0-9+.-]*:/.test(destination)
  );
}

function isPathInsideRoot(root: string, targetPath: string): boolean {
  const relativePath = path.relative(root, targetPath);
  return relativePath === '' || (!relativePath.startsWith(`..${path.sep}`) && relativePath !== '..');
}

function markdownReferenceProblemReason(
  root: string,
  sourceFile: string,
  reference: MarkdownReference,
  anchorCache: Map<string, Set<string>>,
): MarkdownLinkProblem['reason'] | undefined {
  const destination = reference.destination;
  if (!destination.startsWith('#') && isExternalDestination(destination)) return undefined;
  const [rawTarget = '', rawAnchor] = destination.split('#', 2);
  const targetWithoutQuery = rawTarget.split('?', 1)[0] ?? '';
  const decodedTarget = decodeLinkComponent(targetWithoutQuery);
  const targetPath = decodedTarget ? path.resolve(path.dirname(sourceFile), decodedTarget) : sourceFile;
  if (!isPathInsideRoot(root, targetPath)) return 'outside-root';
  if (!existsSync(targetPath)) return 'missing-target';
  return markdownAnchorProblemReason(targetPath, rawAnchor, anchorCache);
}

function markdownAnchorProblemReason(
  targetPath: string,
  rawAnchor: string | undefined,
  anchorCache: Map<string, Set<string>>,
): MarkdownLinkProblem['reason'] | undefined {
  if (rawAnchor === undefined || path.extname(targetPath).toLocaleLowerCase('en') !== '.md') return undefined;
  const decodedAnchor = decodeLinkComponent(rawAnchor);
  const targetAnchors = anchorCache.get(targetPath) ?? collectMarkdownAnchors(readFileSync(targetPath, 'utf8'));
  anchorCache.set(targetPath, targetAnchors);
  return targetAnchors.has(decodedAnchor) ? undefined : 'missing-anchor';
}

export function findBrokenMarkdownLinks(
  rootPath: string,
  changedArchiveNotes: readonly string[] = [],
): MarkdownLinkProblem[] {
  const root = path.resolve(rootPath);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new Error(`Markdown link root is not a directory: ${root}`);
  }

  const problems: MarkdownLinkProblem[] = [];
  const anchorCache = new Map<string, Set<string>>();

  const sources = collectMarkdownFiles(root);
  for (const note of changedArchiveNotes) {
    const source = path.resolve(root, note);
    if (!isPathInsideRoot(path.join(root, 'docs/archive'), source) || !source.endsWith('.md')) {
      throw new Error('Expected a Markdown file in the source archive');
    }
    sources.push(source);
  }
  for (const sourceFile of sources) {
    const markdown = readFileSync(sourceFile, 'utf8');
    const scannableMarkdown = maskIgnoredMarkdown(markdown);

    for (const missingReference of collectMissingReferenceDefinitions(scannableMarkdown)) {
      problems.push({
        sourcePath: toRepoPath(root, sourceFile),
        line: missingReference.line,
        destination: missingReference.destination,
        reason: 'missing-reference',
      });
    }

    for (const reference of collectMarkdownReferences(scannableMarkdown)) {
      const reason = markdownReferenceProblemReason(root, sourceFile, reference, anchorCache);
      if (reason !== undefined) {
        problems.push({
          sourcePath: toRepoPath(root, sourceFile),
          line: reference.line,
          destination: reference.destination,
          reason,
        });
      }
    }
  }

  return problems.sort((left, right) => {
    const pathOrder = compareText(left.sourcePath, right.sourcePath);
    if (pathOrder !== 0) return pathOrder;
    if (left.line !== right.line) return left.line - right.line;
    return compareText(left.destination, right.destination);
  });
}

export function assertMarkdownLinksValid(rootPath: string, changedArchiveNotes: readonly string[] = []): void {
  const problems = findBrokenMarkdownLinks(rootPath, changedArchiveNotes);
  if (problems.length === 0) {
    return;
  }

  throw new Error(
    [
      `Broken local Markdown references found under ${path.resolve(rootPath)}:`,
      ...problems.map(
        (problem) => `  - ${problem.sourcePath}:${problem.line} -> ${problem.destination} (${problem.reason})`,
      ),
    ].join('\n'),
  );
}

function readRootOptionValue(args: readonly string[], index: number): string {
  const value = args[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error('--root requires a directory path.');
  }
  return value;
}

function parseRootArgument(args: readonly string[]): string {
  let root: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--') {
      continue;
    }
    if (argument === '--root') {
      root = readRootOptionValue(args, index);
      index += 1;
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      console.log('Usage: pnpm docs:links:check -- --root <generated-public-tree>');
      process.exit(0);
    }
    throw new Error(`Unknown argument: ${argument}`);
  }
  if (root !== undefined) {
    return root;
  }
  if (existsSync(path.join(process.cwd(), '.public-repository'))) {
    return process.cwd();
  }
  throw new Error('--root is required outside a generated public repository.');
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  try {
    const root = parseRootArgument(process.argv.slice(2));
    assertMarkdownLinksValid(root);
    console.log(`Markdown links are valid under ${path.resolve(root)}.`);
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
