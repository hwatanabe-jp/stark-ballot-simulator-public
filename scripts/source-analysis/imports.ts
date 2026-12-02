import type { Node } from 'oxc-parser';
import {
  forEachChild,
  isNode,
  isStaticMember,
  isStringLiteral,
  isStaticTemplate,
  parseSyntax,
  staticText,
} from './source';

function quotedTypeTextEnd(comment: string, start: number): number {
  const quote = comment[start];
  for (let index = start + 1; index < comment.length; index += 1) {
    if (comment[index] === '\\') index += 1;
    else if (comment[index] === quote) return index;
  }
  return comment.length;
}

const TYPE_TEXT_QUOTES = new Set(['"', "'", '`']);

function jsDocTypeExpressionEnd(comment: string, start: number): number {
  let depth = 1;
  for (let index = start; index < comment.length; index += 1) {
    const character = comment[index];
    if (character !== undefined && TYPE_TEXT_QUOTES.has(character)) {
      index = quotedTypeTextEnd(comment, index);
    } else if (character === '{') depth += 1;
    else if (character === '}' && --depth === 0) {
      return index;
    }
  }
  throw new Error('Unterminated JSDoc type expression.');
}

const JSDOC_TYPE_TAGS = new Set(['type', 'typedef', 'param', 'return', 'returns', 'throws', 'extends', 'implements']);

function jsDocTypeExpressions(rawComment: string): string[] {
  const comment = rawComment.replace(/^[\t ]*\* ?/gmu, '');
  const expressions: string[] = [];
  // Block boundaries require a line prefix. Typed tags can also share a line.
  const tagPattern = /(?:(^[\t ]*@)|@)([A-Za-z][\w-]*)(?=[\s{]|$)(\s*\{)?/u;
  const fencePattern = /^ {0,3}(`{3,}(?=[^`\r\n\u2028\u2029]*$)|~{3,})(.*)$/u;
  const tokens = new RegExp(`${tagPattern.source}|${fencePattern.source}`, 'gmu');
  let inExample = false;
  let fence: string | undefined;
  for (let match = tokens.exec(comment); match; match = tokens.exec(comment)) {
    const [, blockTagStart, tag, openingBrace, marker, fenceInfo] = match;
    if (marker) {
      if (!fence) fence = marker;
      else if (marker.startsWith(fence) && /^[\t ]*$/u.test(fenceInfo ?? '')) fence = undefined;
      continue;
    }
    if (fence || !tag) continue;
    if (blockTagStart) inExample = tag === 'example';
    if (inExample || !openingBrace || !JSDOC_TYPE_TAGS.has(tag)) continue;
    const end = jsDocTypeExpressionEnd(comment, tokens.lastIndex);
    expressions.push(comment.slice(tokens.lastIndex, end));
    tokens.lastIndex = end + 1;
  }
  return expressions;
}

function isImportMeta(node: Node): boolean {
  return node.type === 'MetaProperty' && node.meta.name === 'import' && node.property.name === 'meta';
}

function isModuleLoader(callee: Node): boolean {
  if (isNode(callee, 'Identifier')) return callee.name === 'require';
  if (!isStaticMember(callee)) return false;
  const object = callee.object;
  if (isNode(object, 'Identifier')) {
    return (
      (object.name === 'require' && callee.property.name === 'resolve') ||
      (object.name === 'module' && callee.property.name === 'require')
    );
  }
  return isImportMeta(object) && callee.property.name === 'resolve';
}

function referencedModuleNode(node: Node): Node | null | undefined {
  if (
    node.type === 'ImportDeclaration' ||
    node.type === 'ExportNamedDeclaration' ||
    node.type === 'ExportAllDeclaration' ||
    node.type === 'ImportExpression' ||
    node.type === 'TSImportType'
  )
    return node.source;
  if (node.type === 'TSExternalModuleReference') return node.expression;
  if (node.type === 'CallExpression' && isModuleLoader(node.callee)) return node.arguments[0];
  return undefined;
}

function visitJsDocImportExpression(expression: string, fileName: string, visit: (node: Node) => void): void {
  try {
    const typeSource = parseSyntax('jsdoc-type.ts', `declare function documented(): ${expression};`).program;
    if (typeSource.body.length !== 1 || typeSource.body[0]?.type !== 'TSDeclareFunction') {
      throw new Error('Expected one complete JSDoc type expression.');
    }
    visit(typeSource);
  } catch (error) {
    throw new Error(`Cannot analyze JSDoc in ${fileName}: ${expression}`, { cause: error });
  }
}

export function moduleSpecifiers(source: string, fileName: string): string[] {
  const syntax = parseSyntax(fileName, source);
  const specifiers: Array<{ position: number; value: string }> = [];
  function visit(node: Node, position?: number): void {
    const reference = referencedModuleNode(node);
    if (isStringLiteral(reference) || isStaticTemplate(reference)) {
      specifiers.push({ position: position ?? reference.start, value: staticText(reference) });
    }
    forEachChild(node, (child) => visit(child, position));
  }
  visit(syntax.program);
  for (const comment of syntax.comments) {
    if (comment.type !== 'Block' || !comment.value.startsWith('*')) continue;
    for (const expression of jsDocTypeExpressions(comment.value)) {
      if (!/\bimport\s*\(/u.test(expression)) continue;
      visitJsDocImportExpression(expression, fileName, (node) => visit(node, comment.start));
    }
  }
  return specifiers.sort((left, right) => left.position - right.position).map(({ value }) => value);
}
