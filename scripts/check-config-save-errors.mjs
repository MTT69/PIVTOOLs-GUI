#!/usr/bin/env node
/**
 * Check that every config save in the GUI shows its failure.
 *
 * The backend refuses a config change it cannot validate (HTTP 400, `status: "CONFIG_REFUSED"`,
 * one line per problem in `text`). A refusal that only reaches the console leaves the user
 * believing the change was saved, so every save must route its failure through `saveErrorText`
 * (src/lib/api.ts) to something the user sees. The saves are every call of
 * `POST /backend/update_config` (config.yaml) and every POST to `/backend/calibration/settings`
 * (a calibration source's settings.yaml); a GET of the latter is a load, not a save.
 *
 * How a call site is judged, on the TypeScript syntax tree of every file under src/:
 *   - A call inside a `try` is judged by its `catch`: the text `saveErrorText(...)` makes must reach
 *     a call other than `console`, a `return`, a `throw` or a `new`. Stored in a name (`const x =`
 *     in the catch, or `x =` into a name of the enclosing function), it must reach one of those
 *     through a use of that name. A bare call, a property write, a name never used or used only
 *     by `console` shows nothing. A catch that rethrows hands the error to the function's callers;
 *     one that does neither is a silent failure.
 *   - A call outside any `try` (or rethrown) propagates: every caller of the enclosing function
 *     (found by name across src/, including a JSX prop or an object property it is passed as) is
 *     judged the same way. A function with no caller, or an anonymous callback such as a timer,
 *     is a silent failure. A call neither awaited nor returned is a silent failure: its
 *     rejection reaches nobody.
 *   - `useConfigUpdate().updateConfig` never throws: it returns `{ success, error }`, with
 *     `error` built by `saveErrorText`. Each call of it must pass `<result>.error` to something
 *     other than `console` in the same function.
 *
 * The check is syntactic: it proves the server's text is handed to a non-console call, not that
 * the call renders it. Every site is printed with the call that receives the text, for review.
 *
 * Run from the GUI root:  node scripts/check-config-save-errors.mjs [src-dir]   (npm run check:save-errors)
 * `src-dir` defaults to src/. Exit status 0 when every site shows its failure, 1 otherwise (each
 * silent site is listed), 2 when the tree is missing.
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

/**
 * The backend routes that write a config file, each with whether only a POST to it writes:
 * `update_config` writes config.yaml whatever the call; `calibration/settings` writes a source's
 * settings.yaml on POST and answers its settings on GET.
 */
const SAVE_ROUTES = [
  { route: /update_config/, postOnly: false },
  { route: /calibration\/settings(?![\w/])/, postOnly: true },
];
/** The calls that reach a backend route with a URL as their first argument. */
const REQUEST_FUNCTIONS = new Set(['postJson', 'fetchJson', 'fetch']);
/** The one formatter of a failed save: a refused config's every issue line, else the message. */
const FORMATTER = 'saveErrorText';
/** The hook whose `updateConfig` returns `{ success, error }` instead of throwing. */
const RESULT_HOOK = 'useConfigUpdate';
const RESULT_HOOK_MEMBER = 'updateConfig';

/** A path with forward slashes, as TypeScript stores `SourceFile.fileName`. */
const slashes = (p) => p.replace(/\\/g, '/');

function sourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

function parse(file) {
  const text = fs.readFileSync(file, 'utf8');
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
}

function walk(node, visit) {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function where(node) {
  const sf = node.getSourceFile();
  const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
  return `${path.relative(path.dirname(SRC), sf.fileName).replace(/\\/g, '/')}:${line + 1}`;
}

function calleeName(call) {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return null;
}

function isConsoleCall(node) {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'console';
}

const isFunctionLike = (n) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n)
  || ts.isArrowFunction(n) || ts.isMethodDeclaration(n);

/** What first receives a formatted text in `block` (see `receiverOf`), else null. */
function visibleFormatterUse(block) {
  let found = null;
  walk(block, (n) => {
    if (found || !ts.isCallExpression(n) || calleeName(n) !== FORMATTER) return;
    found = receiverOf(n, block, new Set());
  });
  return found;
}

const isPlainAssignment = (n) => ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken;

/**
 * What the text at `node` flows into within `scope`: the enclosing non-console call
 * ("callee(...)"), a `new`, a `return` or a `throw`. Stored in a name (`const x = ...`, or
 * `x = ...` into a name of the enclosing function), whatever a use of that name flows into
 * ("callee(...) via x"). Null when it reaches none: a console call, a bare statement, a
 * property write, a name never used. `seen` stops a name followed twice.
 */
function receiverOf(node, scope, seen) {
  for (let n = node, p = node.parent; p && n !== scope; n = p, p = p.parent) {
    if (isConsoleCall(p)) return null;
    // The callee position (`text.trim()`) carries the text on to the call's own value.
    if (ts.isCallExpression(p) && n !== p.expression) return `${calleeName(p) ?? 'call'}(...)`;
    if (ts.isNewExpression(p)) return `new ${p.expression.getText()}(...)`;
    if (ts.isReturnStatement(p)) return 'return';
    if (ts.isThrowStatement(p)) return 'throw';
    if (ts.isVariableDeclaration(p) && n === p.initializer && ts.isIdentifier(p.name)) {
      return carriedBy(p.name, scope, seen);
    }
    if (isPlainAssignment(p) && n === p.right) {
      return ts.isIdentifier(p.left) ? carriedBy(p.left, enclosingFunction(p), seen) : null;
    }
  }
  return null;
}

/** What a use of the name `name` (declared or assigned the text) in `scope` flows into, else null. */
function carriedBy(name, scope, seen) {
  const key = `${name.text}@${scope.pos}`;
  if (seen.has(key)) return null;
  seen.add(key);
  let found = null;
  walk(scope, (n) => {
    if (found || !ts.isIdentifier(n) || n.text !== name.text || n === name) return;
    const p = n.parent;
    const isWrite = (ts.isVariableDeclaration(p) && p.name === n) || (isPlainAssignment(p) && p.left === n);
    const isMemberName = (ts.isPropertyAccessExpression(p) && p.name === n) || (ts.isPropertyAssignment(p) && p.name === n);
    if (isWrite || isMemberName) return;
    const receiver = receiverOf(n, scope, seen);
    if (receiver) found = `${receiver} via ${name.text}`;
  });
  return found;
}

function containsKind(block, test) {
  let found = false;
  walk(block, (n) => { if (!found && test(n)) found = true; });
  return found;
}

/**
 * How a function is called: `{ name, files }`, where `files` limits the search for its callers
 * (null: every file). A declaration, const or object property is called by its name anywhere; a
 * JSX prop only inside the component that receives it.
 */
function functionName(fn) {
  if ((ts.isFunctionDeclaration(fn) || ts.isMethodDeclaration(fn)) && fn.name) return { name: fn.name.getText(), files: null };
  let p = fn.parent;
  // useCallback(async () => {...}, deps) assigned to a const
  if (ts.isCallExpression(p) && calleeName(p) === 'useCallback') p = p.parent;
  if (ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return { name: p.name.text, files: null };
  if (ts.isPropertyAssignment(p)) return { name: p.name.getText(), files: null };
  if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) return jsxProp(p.parent);
  return null;
}

/** A JSX attribute as `{ name, files }`: the prop name, called only in the file of the component the element renders. */
function jsxProp(attribute) {
  const element = attribute.parent.parent; // JsxAttributes -> JsxOpeningElement | JsxSelfClosingElement
  const file = componentFile(element.getSourceFile(), element.tagName.getText());
  return { name: attribute.name.getText(), files: file ? [file] : [] };
}

/** The file that defines component `tag` as `sf` sees it: `sf` itself, or the file its import of `tag` resolves to. */
function componentFile(sf, tag) {
  let found = null;
  walk(sf, (n) => {
    if (found || !ts.isImportDeclaration(n) || !n.importClause) return;
    const clause = n.importClause;
    const named = clause.namedBindings && ts.isNamedImports(clause.namedBindings)
      ? clause.namedBindings.elements.map((e) => e.name.text) : [];
    if (clause.name?.text !== tag && !named.includes(tag)) return;
    found = resolveModule(sf.fileName, n.moduleSpecifier.text);
  });
  if (found) return found;
  return findFunctionNamed(sf, tag) || hasConstNamed(sf, tag) ? slashes(sf.fileName) : null;
}

function hasConstNamed(sf, name) {
  return containsKind(sf, (n) => ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === name);
}

/** Resolve `@/x` (tsconfig paths) or a relative specifier to a source file, else null. */
function resolveModule(fromFile, spec) {
  let base;
  if (spec.startsWith('@/')) base = path.join(SRC, spec.slice(2));
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec);
  else return null;
  for (const candidate of [`${base}.tsx`, `${base}.ts`, path.join(base, 'index.tsx'), path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate)) return slashes(candidate);
  }
  return null;
}

/**
 * The names a function is called by once it is passed as a value: a JSX prop `prop={name}`
 * (called inside that component) or an object property `key: name`.
 */
function aliasesOf(files, name) {
  const out = [];
  for (const sf of files) {
    walk(sf, (n) => {
      if (!ts.isIdentifier(n) || n.text !== name) return;
      const p = n.parent;
      if (ts.isJsxExpression(p) && ts.isJsxAttribute(p.parent)) out.push(jsxProp(p.parent));
      else if (ts.isPropertyAssignment(p) && p.initializer === n && p.name.getText() !== name) {
        out.push({ name: p.name.getText(), files: null });
      }
    });
  }
  return out;
}

/** Whether the promise of `call` is awaited or returned, so a `try` or a caller can see its rejection. */
function promiseReachesSomeone(call) {
  let n = call;
  // await x / return x / arrow body x / x.then(...) chains, through parentheses and `as`
  while (ts.isParenthesizedExpression(n.parent) || ts.isAsExpression(n.parent)) n = n.parent;
  const p = n.parent;
  if (ts.isAwaitExpression(p) || ts.isReturnStatement(p)) return true;
  if (ts.isArrowFunction(p) && p.body === n) return true;
  return false;
}

/**
 * Judge one throwing call: 'shown' (with the receiver), 'silent' (with the reason), or
 * 'propagates' (with the enclosing function) when its error goes to the function's caller.
 */
function judgeThrowing(call) {
  if (!promiseReachesSomeone(call)) {
    return { verdict: 'silent', how: 'not awaited or returned: its rejection reaches nobody' };
  }
  let n = call;
  for (let p = n.parent; p; n = p, p = p.parent) {
    if (isFunctionLike(p)) return { verdict: 'propagates', fn: p };
    if (ts.isTryStatement(p) && n === p.tryBlock && p.catchClause) {
      const block = p.catchClause.block;
      const receiver = visibleFormatterUse(block);
      if (receiver) return { verdict: 'shown', how: `catch passes ${FORMATTER} to ${receiver}`, at: block };
      if (containsKind(block, ts.isThrowStatement)) continue;
      return { verdict: 'silent', how: `catch never passes ${FORMATTER}(...) to a non-console call`, at: block };
    }
  }
  return { verdict: 'silent', how: 'outside any function' };
}

function callsByName(files, name) {
  const out = [];
  for (const sf of files) {
    walk(sf, (n) => { if (ts.isCallExpression(n) && calleeName(n) === name) out.push(n); });
  }
  return out;
}

/** Every call of a function known as `ref` ({ name, files }), following the names it is passed on under. */
function callersOf(files, ref, fn) {
  const scoped = (r) => (r.files === null ? files : files.filter((sf) => r.files.includes(slashes(sf.fileName))));
  const refs = [ref];
  const seenRefs = new Set();
  const calls = [];
  while (refs.length) {
    const r = refs.pop();
    const key = `${r.name}@${r.files?.join('|') ?? '*'}`;
    if (seenRefs.has(key)) continue;
    seenRefs.add(key);
    calls.push(...callsByName(scoped(r), r.name).filter((c) => !isInside(c, fn)).map((c) => ({ call: c, name: r.name })));
    refs.push(...aliasesOf(scoped(r), r.name));
  }
  return calls;
}

/**
 * Follow one throwing call to every place its failure is shown. Returns the leaves:
 * { site, verdict, how, via } for each place the error ends up.
 */
function traceThrowing(files, call, seen = new Set()) {
  const key = where(call);
  if (seen.has(key)) return [];
  seen.add(key);
  const j = judgeThrowing(call);
  if (j.verdict !== 'propagates') return [{ site: key, verdict: j.verdict, how: j.how }];
  const ref = functionName(j.fn);
  if (!ref) return [{ site: key, verdict: 'silent', how: 'thrown out of an anonymous callback that nothing awaits' }];
  const callers = callersOf(files, ref, j.fn);
  if (callers.length === 0) return [{ site: key, verdict: 'silent', how: `thrown out of ${ref.name}, which nothing calls` }];
  return callers.flatMap(({ call: c, name }) => traceThrowing(files, c, seen)
    .map((leaf) => ({ ...leaf, via: [name, ...(leaf.via ?? [])] })));
}

function isInside(node, ancestor) {
  for (let n = node; n; n = n.parent) if (n === ancestor) return true;
  return false;
}

/** The local names `const { updateConfig: X } = useConfigUpdate()` binds in `sf`. */
function resultHookNames(sf) {
  const names = [];
  walk(sf, (n) => {
    if (!ts.isVariableDeclaration(n) || !n.initializer || !ts.isObjectBindingPattern(n.name)) return;
    if (!ts.isCallExpression(n.initializer) || calleeName(n.initializer) !== RESULT_HOOK) return;
    for (const el of n.name.elements) {
      const member = (el.propertyName ?? el.name).getText();
      if (member === RESULT_HOOK_MEMBER) names.push(el.name.getText());
    }
  });
  return names;
}

/** The variable a result-style call's value lands in: `const r = await f()` or `f().then(r => ...)`. */
function resultBinding(call) {
  let n = call;
  while (ts.isAwaitExpression(n.parent) || ts.isParenthesizedExpression(n.parent)) n = n.parent;
  if (ts.isVariableDeclaration(n.parent) && ts.isIdentifier(n.parent.name)) {
    return { name: n.parent.name.text, scope: enclosingFunction(call) };
  }
  if (ts.isPropertyAccessExpression(n.parent) && n.parent.name.text === 'then' && ts.isCallExpression(n.parent.parent)) {
    const handler = n.parent.parent.arguments[0];
    if (handler && isFunctionLike(handler) && handler.parameters[0] && ts.isIdentifier(handler.parameters[0].name)) {
      return { name: handler.parameters[0].name.text, scope: handler };
    }
  }
  return null;
}

function enclosingFunction(node) {
  for (let n = node.parent; n; n = n.parent) if (isFunctionLike(n)) return n;
  return node.getSourceFile();
}

/** Judge one result-style call: its `<result>.error` must reach a non-console call. */
function judgeResult(call) {
  const binding = resultBinding(call);
  if (!binding) return { verdict: 'silent', how: 'its { success, error } result is discarded' };
  const isResultError = (a) => ts.isPropertyAccessExpression(a) && a.name.text === 'error'
    && ts.isIdentifier(a.expression) && a.expression.text === binding.name;
  // `<result>.error`, and any local const built from it, carries the text.
  const carriers = new Set();
  walk(binding.scope, (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer && containsKind(n.initializer, isResultError)) {
      carriers.add(n.name.text);
    }
  });
  const carriesText = (a) => isResultError(a) || (ts.isIdentifier(a) && carriers.has(a.text)
    && !(ts.isVariableDeclaration(a.parent) && a.parent.name === a));
  let receiver = null;
  walk(binding.scope, (n) => {
    if (receiver || !ts.isCallExpression(n) || isConsoleCall(n)) return;
    for (const arg of n.arguments) {
      if (containsKind(arg, carriesText)) { receiver = `${calleeName(n) ?? 'call'}(...)`; return; }
    }
  });
  if (receiver) return { verdict: 'shown', how: `${binding.name}.error goes to ${receiver}` };
  return { verdict: 'silent', how: `${binding.name}.error never reaches a non-console call` };
}

/** Whether a request call POSTs: `postJson`, or `fetchJson` / `fetch` given `{ method: 'POST' }`. */
function isPost(call) {
  if (calleeName(call) === 'postJson') return true;
  const init = call.arguments[1];
  if (!init || !ts.isObjectLiteralExpression(init)) return false;
  return init.properties.some((p) => ts.isPropertyAssignment(p) && p.name.getText() === 'method'
    && ts.isStringLiteralLike(p.initializer) && p.initializer.text.toUpperCase() === 'POST');
}

function saveCalls(sf) {
  const out = [];
  walk(sf, (n) => {
    if (!ts.isCallExpression(n) || !REQUEST_FUNCTIONS.has(calleeName(n) ?? '')) return;
    const url = n.arguments[0];
    if (!url) return;
    const text = url.getText();
    if (SAVE_ROUTES.some(({ route, postOnly }) => route.test(text) && (!postOnly || isPost(n)))) out.push(n);
  });
  return out;
}

/** Whether a throwing save site is the result hook's own request (its catch returns the text instead). */
function isResultHookRequest(call) {
  const fn = enclosingFunction(call);
  return functionName(fn)?.name === RESULT_HOOK_MEMBER && isInside(fn, findFunctionNamed(call.getSourceFile(), RESULT_HOOK));
}

function findFunctionNamed(sf, name) {
  let found = null;
  walk(sf, (n) => { if (!found && ts.isFunctionDeclaration(n) && n.name?.text === name) found = n; });
  return found;
}

function main() {
  const files = sourceFiles(SRC).map(parse);
  const rows = [];
  for (const sf of files) {
    for (const call of saveCalls(sf)) {
      if (isResultHookRequest(call)) {
        const j = judgeThrowing(call);
        const returns = j.verdict === 'shown' && j.at && containsKind(j.at, ts.isReturnStatement);
        rows.push({
          site: where(call), kind: 'request',
          leaves: [returns
            ? { site: where(call), verdict: 'shown', how: `${RESULT_HOOK}().${RESULT_HOOK_MEMBER} returns it as { error } (each caller checked below)` }
            : { site: where(call), verdict: 'silent', how: `${RESULT_HOOK}().${RESULT_HOOK_MEMBER} must build its returned error with ${FORMATTER}` }],
        });
        continue;
      }
      rows.push({ site: where(call), kind: 'request', leaves: traceThrowing(files, call) });
    }
    for (const name of resultHookNames(sf)) {
      for (const call of callsByName([sf], name)) {
        rows.push({ site: where(call), kind: `${RESULT_HOOK}().${RESULT_HOOK_MEMBER}`, leaves: [{ site: where(call), ...judgeResult(call) }] });
      }
    }
  }

  let silent = 0;
  for (const row of rows) {
    console.log(`${row.site}  [${row.kind}]`);
    if (row.leaves.length === 0) {
      silent += 1;
      console.log('    SILENT no path to a shown error was traced (a call cycle)');
    }
    for (const leaf of row.leaves) {
      const via = leaf.via?.length ? ` via ${leaf.via.join(' -> ')}` : '';
      const mark = leaf.verdict === 'shown' ? 'shown ' : 'SILENT';
      if (leaf.verdict !== 'shown') silent += 1;
      console.log(`    ${mark} ${leaf.site}${via}: ${leaf.how}`);
    }
  }
  console.log(`\n${rows.length} config save sites, ${silent} silent failure path(s).`);
  process.exit(silent === 0 ? 0 : 1);
}

main();
