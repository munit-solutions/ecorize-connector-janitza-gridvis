// @ts-check

// Rules of our own that neither oxlint nor a plugin has. Oxlint runs them as a JS plugin, see
// https://oxc.rs/docs/guide/usage/linter/js-plugins

/**
 * Whether Zod's `z` appears anywhere in a node, like in `z.string().min(1)` or `optional(z.string())`. A `z` of
 * its own, like the parameter in `refine((z) => z.trim().length > 0)`, is not Zod's.
 * @param {any} node
 * @param {any} context
 * @returns {boolean}
 */
function containsZod(node, context) {
  if (node.type === "Identifier")
    return node.name === "z" && isZod(node, context);
  return Object.entries(node).some(
    ([key, value]) =>
      key !== "parent" &&
      (Array.isArray(value) ? value : [value]).some(
        (child) =>
          typeof child?.type === "string" && containsZod(child, context),
      ),
  );
}

/**
 * Whether an identifier `z` is Zod's: imported, or not declared in the file at all.
 * @param {any} identifier
 * @param {any} context
 */
function isZod(identifier, context) {
  for (
    let scope = context.sourceCode.getScope(identifier);
    scope;
    scope = scope.upper
  ) {
    const variable = scope.set.get("z");
    if (variable)
      return variable.defs.some(
        (/** @type {any} */ def) => def.type === "ImportBinding",
      );
  }
  return true;
}

/**
 * Whether an import or export only brings in types, like `import type { AppRouter }` or
 * `import { type AppRouter }`.
 * @param {any} node
 */
function isTypeOnly(node) {
  return (
    node.importKind === "type" ||
    node.exportKind === "type" ||
    (node.specifiers?.length > 0 &&
      node.specifiers.every(
        (/** @type {any} */ specifier) =>
          specifier.importKind === "type" || specifier.exportKind === "type",
      ))
  );
}

/** Array methods that call the function they get right away. */
const ARRAY_CALLBACKS = new Set([
  "every",
  "filter",
  "find",
  "findIndex",
  "findLast",
  "findLastIndex",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "some",
  "sort",
  "toSorted",
]);

/** @param {any} node */
function isFunction(node) {
  return (
    node.type === "FunctionDeclaration" ||
    node.type === "FunctionExpression" ||
    node.type === "ArrowFunctionExpression"
  );
}

/** Nodes that only pass on the value inside them, like `a as B`. */
const WRAPPERS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
]);

/**
 * Where a value goes, past wrappers like `cond ? a : b`: the node that uses it, and the node in it that holds the value.
 * @param {any} node
 * @returns {{ child: any, parent: any }}
 */
function usedIn(node) {
  let child = node;
  while (passesOn(child.parent, child)) child = child.parent;
  return { child, parent: child.parent };
}

/**
 * Whether a node passes on the value of a child as its own, like `cond ? a : b` does with `a` and `b`, but not `cond`.
 * @param {any} node
 * @param {any} child
 */
function passesOn(node, child) {
  if (node.type === "ConditionalExpression") return node.test !== child;
  if (node.type === "LogicalExpression")
    return node.right === child || node.operator !== "&&";
  return WRAPPERS.has(node.type);
}

/**
 * The variable an identifier declares or refers to.
 * @param {any} identifier
 * @param {any} context
 * @param {any} start The scope to start looking in, like the one around a function for the function's own name, so a
 *   variable of the same name inside it isn't found instead.
 */
function variableOf(
  identifier,
  context,
  start = context.sourceCode.getScope(identifier),
) {
  for (let scope = start; scope; scope = scope.upper) {
    const variable = scope.set.get(identifier.name);
    if (variable) return variable;
  }
  return undefined;
}

/**
 * The name of the function or method a call calls, like `useMemo` for `React.useMemo(…)`.
 * @param {any} call
 * @returns {string | undefined}
 */
function calleeName(call) {
  if (call.callee.type === "Identifier") return call.callee.name;
  if (
    call.callee.type === "MemberExpression" &&
    !call.callee.computed &&
    call.callee.property.type === "Identifier"
  )
    return call.callee.property.name;
  return undefined;
}

/**
 * The name a function is known by: its own, or that of the variable it's assigned to, also through `memo(…)` or
 * `forwardRef(…)`. An anonymous default export and the `component` (or `errorComponent`, …) of a route are components.
 * @param {any} fn
 * @returns {string}
 */
function functionName(fn) {
  let { child, parent } = usedIn(fn);
  while (
    parent.type === "CallExpression" &&
    ["memo", "forwardRef"].includes(calleeName(parent) ?? "")
  )
    ({ child, parent } = usedIn(parent));
  if (fn.id) return fn.id.name;
  if (parent.type === "VariableDeclarator" && parent.id.type === "Identifier")
    return parent.id.name;
  return parent.type === "ExportDefaultDeclaration" ||
    (parent.type === "Property" &&
      parent.value === child &&
      /^(c|.*C)omponent$/.test(parent.key.name ?? parent.key.value ?? ""))
    ? "Component"
    : "";
}

/**
 * Whether a function is a component or a hook, which their names tell: they start with a capital or `use` and a
 * capital.
 * @param {any} fn
 */
function isComponentOrHook(fn) {
  return /^(use[A-Z0-9]|[A-Z])/.test(functionName(fn));
}

/**
 * Whether a JSX prop of this name takes a function that renders, like `render` or `children`. Other functions, like
 * event handlers, refs or `action`, run later.
 * @param {unknown} name
 */
function isRenderPropName(name) {
  return (
    typeof name === "string" && /^(render|children)$|^render[A-Z]/.test(name)
  );
}

/**
 * The name a helper is declared with, like `label` in `const label = () => …`, `function label() {…}` or
 * `const label = useCallback(() => …)`.
 * @param {any} fn
 */
function helperName(fn) {
  if (fn.type === "FunctionDeclaration") return fn.id;
  let { child, parent } = usedIn(fn);
  if (
    parent.type === "CallExpression" &&
    parent.arguments[0] === child &&
    calleeName(parent) === "useCallback"
  )
    ({ child, parent } = usedIn(parent));
  return parent.type === "VariableDeclarator" && parent.id.type === "Identifier"
    ? parent.id
    : undefined;
}

/**
 * Whether a function runs while the function around it runs: it's called right away, by `useMemo`, an array method or
 * `Array.from`, or it's a render prop. Other JSX props, like event handlers, effects
 * and functions passed to other calls run later, so they don't count.
 * @param {any} fn
 */
function runsWithParent(fn) {
  const { child, parent } = usedIn(fn);
  if (parent.type === "CallExpression") {
    if (parent.callee === child) return true;
    const name = calleeName(parent) ?? "";
    const index = parent.arguments.indexOf(child);
    return (
      (index === 0 &&
        (name === "useMemo" ||
          (parent.callee.type === "MemberExpression" &&
            ARRAY_CALLBACKS.has(name)))) ||
      (index === 1 &&
        parent.callee.type === "MemberExpression" &&
        parent.callee.object.type === "Identifier" &&
        parent.callee.object.name === "Array" &&
        name === "from")
    );
  }
  if (parent.type === "JSXExpressionContainer") {
    const attribute = parent.parent;
    return (
      attribute.type !== "JSXAttribute" || isRenderPropName(attribute.name.name)
    );
  }
  return false;
}

/**
 * Whether a node runs while a component or hook renders. A helper runs during render when it's called during render,
 * or passed to what calls it right away, in the same file.
 * @param {any} node
 * @param {any} context
 * @param {Set<any>} seen The helpers already followed, so a helper that calls itself doesn't loop.
 * @returns {boolean}
 */
function runsDuringRender(node, context, seen = new Set()) {
  for (let fn = node.parent; fn; fn = fn.parent) {
    if (!isFunction(fn)) continue;
    if (isComponentOrHook(fn)) return true;
    const helper = helperName(fn);
    if (helper) {
      if (seen.has(fn)) return false;
      return !!variableOf(
        helper,
        context,
        fn.type === "FunctionDeclaration"
          ? context.sourceCode.getScope(fn).upper
          : undefined,
      )?.references.some(
        (/** @type {any} */ { identifier }) =>
          runsWithParent(identifier) &&
          runsDuringRender(identifier, context, new Set([...seen, fn])),
      );
    }
    if (!runsWithParent(fn)) return false;
  }
  return false;
}

/**
 * Whether a parameter's `formState` is up to date: it's the props of a component, which get it from their parent, or
 * what `Controller` or `FormField` pass their `render` prop.
 * @param {any} fn
 * @param {any} parameter The parameter, or the identifier or pattern in it.
 */
function isCurrentParameter(fn, parameter) {
  const { parent } = usedIn(fn);
  const first = fn.params[0];
  return (
    (parent.type === "JSXExpressionContainer" &&
      parent.parent.type === "JSXAttribute" &&
      parent.parent.name.name === "render" &&
      ["Controller", "FormField"].includes(
        parent.parent.parent.name.property?.name ??
          parent.parent.parent.name.name,
      )) ||
    ((first === parameter ||
      (first?.type === "AssignmentPattern" && first.left === parameter)) &&
      /^[A-Z]/.test(functionName(fn)))
  );
}

/**
 * Whether a value's `formState` is up to date, as it comes from `useFormState`: what `useController` returns, what
 * `Controller` or `FormField` pass their `render` prop, or the props of a component, which get it from their parent.
 * @param {any} value
 * @param {any} context
 */
function hasCurrentFormState(value, context) {
  if (value?.type === "CallExpression")
    return calleeName(value) === "useController";
  if (value?.type !== "Identifier") return false;
  const definition = variableOf(value, context)?.defs[0];
  if (definition?.type === "Parameter")
    return isCurrentParameter(definition.node, definition.name);
  // Only a variable that holds a value, not one taken out of it, like the form in `const { form } = props`.
  return (
    definition?.node.type === "VariableDeclarator" &&
    definition.node.id === definition.name &&
    hasCurrentFormState(definition.node.init, context)
  );
}

export default {
  meta: { name: "ecorize" },
  rules: {
    // `useForm` returns the same object on every render and only swaps its `formState`. When the React Compiler
    // memoizes on the form, what reads `form.formState` during render keeps its first state. Any `formState` but that of
    // a controller or of props counts, as only React Hook Form has them. A function the component passes on, like a
    // column's cell, isn't followed, and neither are helpers in other files or a form spread into props.
    "no-form-state-in-render": {
      meta: {
        type: "problem",
        messages: {
          formState:
            "Read the form's state during render with useFormState({ control: form.control }), not from form.formState, which the React Compiler can memoize with the form and never update.",
        },
      },
      /** @param {any} context */
      create: (context) => ({
        /** @param {any} node */
        MemberExpression(node) {
          if (
            (node.computed
              ? node.property.value === "formState"
              : node.property.name === "formState") &&
            !hasCurrentFormState(node.object, context) &&
            runsDuringRender(node, context)
          ) {
            context.report({ node, messageId: "formState" });
          }
        },
        /** @param {any} node */
        Property(node) {
          const pattern = node.parent;
          if (
            pattern.type !== "ObjectPattern" ||
            node.computed ||
            node.key.type !== "Identifier" ||
            node.key.name !== "formState"
          )
            return;
          const declaration =
            pattern.parent.type === "AssignmentPattern"
              ? pattern.parent.parent
              : pattern.parent;
          if (
            !(
              isFunction(declaration) &&
              isCurrentParameter(declaration, pattern)
            ) &&
            !(
              pattern.parent.type === "VariableDeclarator" &&
              hasCurrentFormState(pattern.parent.init, context)
            ) &&
            runsDuringRender(node, context)
          ) {
            context.report({ node, messageId: "formState" });
          }
        },
      }),
    },
    // `no-restricted-imports` can't express this: in oxlint, the negated globs of one pattern
    // ("everything but the router") also turn off the other patterns.
    "no-backend-imports": {
      meta: {
        type: "problem",
        messages: {
          backend:
            "Don't import anything but the types of the router and trpc directly from the backend!",
          typesOnly:
            "Don't import anything but types directly from the backend!",
        },
      },
      /** @param {any} context */
      create(context) {
        /** @param {any} node */
        function check(node) {
          const source = node.source?.value;
          if (
            typeof source !== "string" ||
            !/(^|\/)\.\.\/backend\//.test(source)
          ) {
            return;
          }
          if (!/\/backend\/src\/(router|trpc)$/.test(source)) {
            context.report({ node, messageId: "backend" });
          } else if (node.type === "ImportExpression" || !isTypeOnly(node)) {
            context.report({ node, messageId: "typesOnly" });
          }
        }
        return {
          ImportDeclaration: check,
          ExportNamedDeclaration: check,
          ExportAllDeclaration: check,
          ImportExpression: check,
        };
      },
    },
    // A rule of its own instead of a pattern of `no-restricted-imports`, so the few files that list things without an
    // inspector can turn it off without turning off the frontend's other restricted imports.
    "no-badge-lists-for-references": {
      meta: {
        type: "problem",
        messages: {
          badgeList:
            "Show references to other entities and sites with EntityReference, EntityReferenceList or the column helpers from @/components/entity-reference. Badge lists are only for things without an inspector.",
        },
      },
      /** @param {any} context */
      create(context) {
        /** @param {any} node */
        function check(node) {
          const source = node.source?.value;
          if (
            typeof source === "string" &&
            /(^|\/)properties\/badge-list-property$/.test(source)
          ) {
            context.report({ node, messageId: "badgeList" });
          }
        }
        return {
          ImportDeclaration: check,
          ExportNamedDeclaration: check,
          ExportAllDeclaration: check,
          ImportExpression: check,
        };
      },
    },
    "no-enum": {
      meta: { type: "problem", messages: { noEnum: "Don't declare enums" } },
      /** @param {any} context */
      create: (context) => ({
        /** @param {any} node */
        TSEnumDeclaration: (node) =>
          context.report({ node, messageId: "noEnum" }),
      }),
    },
    "no-zod-trim": {
      meta: {
        type: "problem",
        messages: {
          noZodTrim:
            "Don't trim user input in Zod schemas — validate it instead, e.g. with NonBlankString (see docs/adr/0004-validate-user-input-do-not-transform-it.md)",
        },
      },
      /** @param {any} context */
      create: (context) => ({
        /** @param {any} node */
        CallExpression(node) {
          if (
            node.callee.type === "MemberExpression" &&
            node.callee.property.type === "Identifier" &&
            node.callee.property.name === "trim" &&
            node.arguments.length === 0 &&
            containsZod(node.callee.object, context)
          ) {
            context.report({ node, messageId: "noZodTrim" });
          }
        },
      }),
    },
  },
};
