import type { ClassDeclaration, ClassMethod, Node, Program } from '@babel/types';
import type { RouteStructure, StaticBody } from '../contracts/inventory.js';

export function children(node: Node): Node[] {
  const result: Node[] = [];
  for (const [key,value] of Object.entries(node)) {
    if (['loc','extra','comments','leadingComments','innerComments','trailingComments','tokens','errors'].includes(key)) continue;
    for (const child of Array.isArray(value) ? value : [value]) {
      if (child && typeof child === 'object' && typeof child.type === 'string') result.push(child as Node);
    }
  }
  return result;
}
/** File-wide conservative suppression: a shadow anywhere withholds that imported signal.
 * This deliberately loses some valid outer-scope observations rather than fabricating routes.
 */
export function shadowedBindings(program: Program): Set<string> {
  const names = new Set<string>();
  function binding(node: Node | null | undefined): void {
    if (!node) return;
    if (node.type === 'Identifier') names.add(node.name);
    else if (node.type === 'RestElement') binding(node.argument);
    else if (node.type === 'AssignmentPattern') binding(node.left);
    else if (node.type === 'TSParameterProperty') binding(node.parameter);
    else if (node.type === 'ObjectPattern') for (const p of node.properties) binding(p.type === 'RestElement' ? p.argument : p.value);
    else if (node.type === 'ArrayPattern') for (const p of node.elements) binding(p);
  }
  function walk(node: Node): void {
    if ('params' in node && Array.isArray(node.params)) for (const p of node.params) binding(p);
    if (node.type === 'CatchClause') binding(node.param);
    if (node.type === 'VariableDeclarator' || node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ClassDeclaration' || node.type === 'ClassExpression' || node.type === 'TSEnumDeclaration' || node.type === 'TSModuleDeclaration' || node.type === 'TSImportEqualsDeclaration') binding(node.id);
    for (const child of children(node)) walk(child);
  }
  walk(program); return names;
}
/** Only unconditional empty or literal-only returns count; no text/payload escapes. */
export function bodyKind(method: ClassMethod): StaticBody {
  const body = method.body.body.filter(s=>s.type !== 'EmptyStatement');
  if (!body.length) return 'empty';
  if (body.length !== 1 || body[0]!.type !== 'ReturnStatement') return 'unknown';
  const value = body[0]!.argument;
  if (!value || ['StringLiteral','NumericLiteral','BooleanLiteral','NullLiteral'].includes(value.type)) return 'constant';
  if (value.type === 'TemplateLiteral' && !value.expressions.length) return 'constant';
  if (value.type === 'ArrayExpression' && !value.elements.length) return 'constant';
  if (value.type === 'ObjectExpression' && !value.properties.length) return 'constant';
  return 'unknown';
}
const identifier = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export function safeIdentifier(name: string): boolean {return identifier.test(name);}
/** Only a sole this.constructorProperty.method() forwarding call is linked.
 * DI provider identity, overrides, inheritance and runtime registration remain unverified.
 */
export function delegation(node: ClassDeclaration, method: ClassMethod, program: Program): RouteStructure['delegate'] {
  if (node.superClass || method.body.body.length !== 1) return undefined;
  const statement = method.body.body[0]!;
  if (statement.type !== 'ReturnStatement') return undefined;
  let call = statement.argument;
  if (call?.type === 'AwaitExpression') call = call.argument;
  if (call?.type !== 'CallExpression' || call.callee.type !== 'MemberExpression' || call.callee.computed || call.callee.property.type !== 'Identifier') return undefined;
  const target = call.callee.object;
  if (target.type !== 'MemberExpression' || target.computed || target.object.type !== 'ThisExpression' || target.property.type !== 'Identifier') return undefined;
  const constructor = node.body.body.find(m=>m.type === 'ClassMethod' && m.kind === 'constructor');
  if (constructor?.type !== 'ClassMethod') return undefined;
  for (const param of constructor.params) {
    if (param.type !== 'TSParameterProperty' || param.decorators?.length || param.parameter.type !== 'Identifier') continue;
    const p = param.parameter;
    if (p.name !== target.property.name || p.decorators?.length || p.typeAnnotation?.type !== 'TSTypeAnnotation') continue;
    const type = p.typeAnnotation.typeAnnotation;
    if (type.type !== 'TSTypeReference' || type.typeName.type !== 'Identifier') continue;
    for (const entry of program.body) {
      if (entry.type !== 'ImportDeclaration' || entry.importKind === 'type' || !/^\.\.?\/[A-Za-z0-9_./-]{1,200}$/.test(entry.source.value)) continue;
      for (const specifier of entry.specifiers) {
        if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type' || specifier.local.name !== type.typeName.name || specifier.imported.type !== 'Identifier') continue;
        if (!safeIdentifier(specifier.imported.name) || !safeIdentifier(call.callee.property.name)) continue;
        return {module:entry.source.value,className:specifier.imported.name,member:call.callee.property.name};
      }
    }
  }
  return undefined;
}
