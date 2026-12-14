import { parse } from '@babel/parser';
import type { CallExpression, Decorator, Node } from '@babel/types';
import { bodyKind, delegation, safeIdentifier, shadowedBindings } from './structure.js';
import type { FileEvidence, InventorySignal, SignalEvidence } from '../contracts/inventory.js';

const verbs = new Map([['Get','GET'],['Post','POST'],['Put','PUT'],['Patch','PATCH'],['Delete','DELETE'],['Head','HEAD'],['Options','OPTIONS'],['All','ALL']]);
/** Parse source text only: no program, module resolution, tsconfig, plugins loaded from disk, or target imports. */
export function analyzeTypeScript(content: string, evidence: FileEvidence, uncertainties: Set<string>): {signals: InventorySignal[]; nest: boolean} {
  let source: ReturnType<typeof parse>;
  try {
    source = parse(content, {sourceType:'unambiguous', attachComment:false, errorRecovery:false,
      plugins:['typescript', 'decorators-legacy', ...(evidence.path.endsWith('.tsx') ? ['jsx' as const] : [])]});
  } catch { uncertainties.add('typescript-parse-error'); return {signals:[], nest:false}; }
  const nestImports = new Map<string, string>(), testImports = new Set<string>();
  for (const statement of source.program.body) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue;
    for (const binding of statement.specifiers) {
      if (binding.type !== 'ImportSpecifier' || binding.importKind === 'type') continue;
      const imported = binding.imported.type === 'Identifier' ? binding.imported.name : binding.imported.value;
      if (statement.source.value === '@nestjs/common') nestImports.set(binding.local.name, imported);
      if (['vitest', '@jest/globals', 'node:test'].includes(statement.source.value) && ['it','test','describe'].includes(imported)) testImports.add(binding.local.name);
    }
  }
  const shadowed = shadowedBindings(source.program);
  for (const name of shadowed) {
    if (nestImports.delete(name) || testImports.delete(name)) uncertainties.add('shadowed-import-unresolved');
  }
  // Identity, not spelling: nested/default/aliased declarations do not prove a named module export.
  const directExports = new Set(source.program.body.flatMap(statement =>
    statement.type === 'ExportNamedDeclaration' && statement.exportKind !== 'type'
      && statement.declaration?.type === 'ClassDeclaration' && !statement.declaration.declare
      ? [statement.declaration] : []));
  const signals: InventorySignal[] = [];
  let nest = false;
  const at = (node: Node): SignalEvidence => ({...evidence, line:node.loc!.start.line});
  function decorators(node: {decorators?: readonly Decorator[] | null}) {
    return (node.decorators ?? []).flatMap(decorator => {
      const call = decorator.expression;
      if (call.type !== 'CallExpression' || call.callee.type !== 'Identifier') return [];
      const name = nestImports.get(call.callee.name);
      return name ? [{name, call, decorator}] : [];
    });
  }
  function literalPath(args: CallExpression['arguments']): string | undefined {
    if (!args.length) return '';
    if (args.length !== 1) return undefined;
    const first = args[0]!;
    let text: string | undefined;
    if (first.type === 'StringLiteral') text = first.value;
    else if (first.type === 'TemplateLiteral' && !first.expressions.length) text = first.quasis[0]?.value.cooked ?? undefined;
    // Only route-shaped data is returned; arbitrary expressions and source snippets stay private.
    return text !== undefined && /^[A-Za-z0-9_/:.*{}?+()-]{0,200}$/.test(text) ? text : undefined;
  }
  function isNode(value: unknown): value is Node {
    return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';
  }
  function visit(node: Node): void {
    if (node.type === 'ClassDeclaration') {
      const classDecorators = decorators(node);
      if (node.id && safeIdentifier(node.id.name)) {
        for (const member of node.body.body) {
          if (member.type === 'ClassMethod' && member.kind === 'method' && !member.computed && member.key.type === 'Identifier' && safeIdentifier(member.key.name)) {
            signals.push({kind:'service', className:node.id.name, member:member.key.name, body:bodyKind(member), ...(directExports.has(node) ? {directNamedExport:true as const} : {}), evidence:at(member)});
          }
        }
      }
      for (const decoration of classDecorators) {
        if (decoration.name === 'UseGuards') signals.push({kind:'auth', evidence:at(decoration.decorator)});
      }
      const controller = classDecorators.find(decoration => decoration.name === 'Controller');
      if (controller) {
        nest = true;
        const prefix = literalPath(controller.call.arguments);
        if (prefix === undefined) uncertainties.add('dynamic-route-unresolved');
        for (const member of node.body.body) {
          if (member.type !== 'ClassMethod') continue;
          for (const decoration of decorators(member)) {
            if (decoration.name === 'UseGuards') signals.push({kind:'auth', evidence:at(decoration.decorator)});
            const method = verbs.get(decoration.name);
            if (!method) continue;
            const suffix = literalPath(decoration.call.arguments);
            if (prefix === undefined || suffix === undefined) { uncertainties.add('dynamic-route-unresolved'); continue; }
            const route = '/' + [prefix, suffix].map(part => part.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/');
            const methodDecorators = decorators(member);
            const custom = (node.decorators?.length ?? 0) !== classDecorators.length || (member.decorators?.length ?? 0) !== methodDecorators.length;
            const guards = [...classDecorators,...methodDecorators].filter(d=>d.name === 'UseGuards');
            const indirect = custom || !!node.superClass || guards.some(d=>!d.call.arguments.length || d.call.arguments.some(a=>a.type !== 'Identifier'));
            if (indirect) uncertainties.add('indirect-auth-unresolved');
            const delegate = delegation(node, member, source.program);
            signals.push({kind:'route', method, route, evidence:at(decoration.decorator), structure:{
              guard:indirect ? 'unknown' : guards.length ? 'present' : 'absent',
              body:bodyKind(member), ...(delegate ? {delegate} : {}),
            }});
          }
        }
      }
    }
    if (node.type === 'Identifier' && ['useGlobalGuards','APP_GUARD','registerAsync','forRootAsync'].includes(node.name)) uncertainties.add('indirect-auth-or-module-unresolved');
    if (node.type === 'CallExpression' && node.callee.type === 'Identifier' && testImports.has(node.callee.name)) {
      signals.push({kind:'test', evidence:at(node)});
    }
    // The parser supplies plain data. Walk syntax nodes, never evaluate expressions or use project plugins.
    for (const [key, value] of Object.entries(node)) {
      if (['loc','extra','comments','leadingComments','innerComments','trailingComments','tokens','errors'].includes(key)) continue;
      if (isNode(value)) visit(value);
      else if (Array.isArray(value)) for (const child of value) if (isNode(child)) visit(child);
    }
  }
  visit(source.program);
  signals.sort((a, b) => a.evidence.line - b.evidence.line);
  return {signals, nest};
}

/** Conservative Prisma model declarations; no datasource URLs, defaults, or model bodies returned. */
export function analyzePrisma(content: string, evidence: FileEvidence): InventorySignal[] {
  const withoutComments = content.replace(/"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, match => match.replace(/[^\n]/g, ' '));
  return withoutComments.split('\n').flatMap((line, index) => /^\s*model\s+[A-Za-z_]\w*\s*\{/.test(line)
    ? [{kind:'schema' as const, model:line.match(/^\s*model\s+([A-Za-z_]\w*)/)![1]!, evidence:{...evidence, line:index + 1}}] : []);
}
