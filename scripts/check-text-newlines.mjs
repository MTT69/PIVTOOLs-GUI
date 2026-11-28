#!/usr/bin/env node
/**
 * Check that the GUI's own text holds no line breaks.
 *
 * `globals.css` sets `white-space: pre-line` on the body, so a backend message (a refused
 * config.yaml or settings.yaml, a save error, a reader's refusal) shows one problem per line
 * wherever it is rendered. That is safe only while the GUI's own strings hold no line break: one
 * would now show as a break on screen. This check finds every string or template literal under
 * src/ whose value holds a newline, on the TypeScript syntax tree, and fails on each one that is
 * not one of these, which never reach the screen as text or set their own whitespace rule:
 *   - an argument of a string method that takes a separator or a search (`text.split('\n')`);
 *   - part of a JSX `style` attribute (a CSS value);
 *   - a child of a JSX element whose own `className` sets a `whitespace-pre*` class, which wins
 *     over the body's rule for that element.
 * JSX text between tags is not checked: JSX drops its line breaks.
 *
 * Run from the GUI root:  node scripts/check-text-newlines.mjs [src-dir]   (npm run check:newlines)
 * `src-dir` defaults to src/. Exit status 0 when no literal breaks the rule, 1 otherwise (each
 * is listed with its file and line), 2 when the tree is missing.
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The tree checked: the GUI's src/, or the directory given as the one argument (to test the check itself). */
const SRC = process.argv[2] ? path.resolve(process.argv[2]) : path.join(ROOT, 'src');
if (!fs.existsSync(SRC)) {
  console.error(`No source tree at ${SRC}`);
  process.exit(2);
}

/** String methods whose argument is a separator or a search, never shown text. */
const SEPARATOR_METHODS = new Set(['split', 'join', 'includes', 'indexOf', 'replace', 'replaceAll', 'startsWith', 'endsWith']);
/** A Tailwind class that sets the element's own whitespace rule (`whitespace-pre`, `-pre-wrap`, `-pre-line`). */
const OWN_WHITESPACE_CLASS = /(^|\s)whitespace-pre(-wrap|-line)?(\s|$)/;
/** How much of an offending literal the report quotes. */
const QUOTE_CHARS = 70;

function sourceFiles(dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...sourceFiles(full));
    else if (/\.tsx?$/.test(entry.name)) files.push(full);
  }
  return files;
}

/** The value of a literal (or a template's piece) that can hold a newline, else null. */
function literalText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) return node.text;
  return null;
}

/** The literal expression `node` belongs to: a template piece's whole template, else the literal. */
function literalExpression(node) {
  let expr = node;
  while (expr.parent && (ts.isTemplateSpan(expr.parent) || ts.isTemplateExpression(expr.parent))) expr = expr.parent;
  return expr;
}

function isSeparatorArgument(expr) {
  const call = expr.parent;
  return Boolean(call) && ts.isCallExpression(call) && call.arguments.includes(expr)
    && ts.isPropertyAccessExpression(call.expression) && SEPARATOR_METHODS.has(call.expression.name.text);
}

function isInStyleAttribute(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (ts.isJsxAttribute(n)) return n.name.getText() === 'style';
  }
  return false;
}

/** Whether `expr` is a `{...}` child of an element whose own className sets its whitespace rule. */
function isInOwnWhitespaceElement(expr) {
  const container = expr.parent;
  if (!container || !ts.isJsxExpression(container) || !container.parent || !ts.isJsxElement(container.parent)) return false;
  const className = container.parent.openingElement.attributes.properties.find(
    (a) => ts.isJsxAttribute(a) && a.name.getText() === 'className',
  );
  const value = className?.initializer;
  return Boolean(value) && ts.isStringLiteral(value) && OWN_WHITESPACE_CLASS.test(value.text);
}

const offenders = [];
for (const file of sourceFiles(SRC)) {
  const text = fs.readFileSync(file, 'utf8');
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const visit = (node) => {
    const value = literalText(node);
    if (value !== null && value.includes('\n')) {
      const expr = literalExpression(node);
      const allowed = isSeparatorArgument(expr) || isInStyleAttribute(node) || isInOwnWhitespaceElement(expr);
      if (!allowed) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        offenders.push(`${path.relative(SRC, file)}:${line + 1}  ${JSON.stringify(value.slice(0, QUOTE_CHARS))}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
}

if (offenders.length > 0) {
  console.log(`${offenders.length} literal(s) put a line break in the GUI's own text (globals.css shows it as a break):`);
  for (const o of offenders) console.log(`  ${o}`);
  process.exit(1);
}
console.log('No literal puts a line break in the GUI\'s own text.');
