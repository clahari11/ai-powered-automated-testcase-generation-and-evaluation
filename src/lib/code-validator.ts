import vm from "node:vm";

/* =========================================================
   CODE VALIDATOR
   Comprehensive static validation of generated code
   before test execution. Catches incomplete/broken
   code and returns actionable errors for LLM feedback.
========================================================= */

export type ValidationResult = {
  valid: boolean;
  errors: string[];
};

/* ---------------------------------------------------------
   BUILT-IN IDENTIFIERS
   Functions/objects that are part of the JS runtime and
   should NOT be flagged as "undefined references".
--------------------------------------------------------- */
const BUILTIN_GLOBALS = new Set([
  // Global functions
  "parseInt",
  "parseFloat",
  "isNaN",
  "isFinite",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
  "eval",
  "setTimeout",
  "setInterval",
  "clearTimeout",
  "clearInterval",
  "typeof",
  "instanceof",
  "void",
  "delete",
  "new",
  "this",
  "arguments",
  "undefined",
  "null",
  "NaN",
  "Infinity",
  "globalThis",
  // Global objects / constructors
  "Math",
  "JSON",
  "Number",
  "String",
  "Array",
  "Object",
  "Boolean",
  "Date",
  "RegExp",
  "Error",
  "TypeError",
  "RangeError",
  "SyntaxError",
  "ReferenceError",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Promise",
  "Symbol",
  "BigInt",
  "Proxy",
  "Reflect",
  "Intl",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "DataView",
  "Float32Array",
  "Float64Array",
  "Int8Array",
  "Int16Array",
  "Int32Array",
  "Uint8Array",
  "Uint16Array",
  "Uint32Array",
  "Uint8ClampedArray",
  "console",
]);

/* ---------------------------------------------------------
   PLACEHOLDER / TODO PATTERNS
   Strings that indicate the code is incomplete.
--------------------------------------------------------- */
const PLACEHOLDER_PATTERNS = [
  /\/\/\s*TODO/i,
  /\/\/\s*FIXME/i,
  /\/\/\s*HACK/i,
  /\/\/\s*your\s*code\s*here/i,
  /\/\/\s*implement\s*(this|here|me)/i,
  /\/\/\s*add\s*(your|the)\s*(code|implementation|logic)/i,
  /\/\/\s*fill\s*in/i,
  /\/\/\s*placeholder/i,
  /\/\/\s*not\s*implemented/i,
  /throw\s+new\s+Error\s*\(\s*["'`].*not\s*implemented.*["'`]\s*\)/i,
  /throw\s+new\s+Error\s*\(\s*["'`].*was\s*not\s*generated.*["'`]\s*\)/i,
  /throw\s+new\s+Error\s*\(\s*["'`].*Please\s*regenerate.*["'`]\s*\)/i,
  /throw\s+new\s+Error\s*\(\s*["'`].*missing\s*implementation.*["'`]\s*\)/i,
  /pass\s*;?\s*$/m,
];

/* ---------------------------------------------------------
   EXTRACT ALL DEFINED FUNCTION NAMES
   Finds functions defined via:
     function name(...)
     const/let/var name = function
     const/let/var name = (...) =>
     const/let/var name = async function
     const/let/var name = async (...) =>
     class Name (methods are handled via method calls)
--------------------------------------------------------- */
function extractDefinedFunctions(code: string): Set<string> {
  const names = new Set<string>();

  // function declarations: function name(...)
  const funcDeclRegex = /\bfunction\s+([a-zA-Z_$][0-9a-zA-Z_$]*)\s*\(/g;
  let m;
  while ((m = funcDeclRegex.exec(code)) !== null) {
    if (m[1]) names.add(m[1]);
  }

  // Arrow / function expressions: const/let/var name = (async)? function | (...) =>
  const assignRegex =
    /\b(?:const|let|var)\s+([a-zA-Z_$][0-9a-zA-Z_$]*)\s*=\s*(?:async\s+)?(?:function|\(|[a-zA-Z_$])/g;
  while ((m = assignRegex.exec(code)) !== null) {
    if (m[1]) names.add(m[1]);
  }

  return names;
}

/* ---------------------------------------------------------
   EXTRACT ALL FUNCTION CALLS
   Finds all identifiers followed by ( that look like
   function invocations. Excludes keywords.
--------------------------------------------------------- */
const JS_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "break",
  "continue",
  "return",
  "try",
  "catch",
  "finally",
  "throw",
  "with",
  "class",
  "extends",
  "super",
  "import",
  "export",
  "default",
  "from",
  "as",
  "yield",
  "await",
  "typeof",
  "instanceof",
  "void",
  "delete",
  "in",
  "of",
  "new",
  "function",
  "async",
]);

function extractCalledFunctions(code: string): Set<string> {
  const calls = new Set<string>();

  // Strip string literals and comments to avoid false positives
  const stripped = code
    .replace(/\/\/[^\n]*/g, "") // single-line comments
    .replace(/\/\*[\s\S]*?\*\//g, "") // multi-line comments
    .replace(/"(?:[^"\\]|\\.)*"/g, '""') // double-quoted strings
    .replace(/'(?:[^'\\]|\\.)*'/g, "''") // single-quoted strings
    .replace(/`(?:[^`\\]|\\.)*`/g, "``"); // template literals

  // Match standalone identifier( patterns.
  // Use negative lookbehind to SKIP method calls like obj.split(), arr.reverse().
  // This prevents flagging built-in prototype methods as "undefined".
  const callRegex = /(?<![.\w])([a-zA-Z_$][0-9a-zA-Z_$]*)\s*\(/g;
  let m;
  while ((m = callRegex.exec(stripped)) !== null) {
    const name = m[1];
    if (!name) continue;
    if (!JS_KEYWORDS.has(name)) {
      calls.add(name);
    }
  }

  return calls;
}

/* ---------------------------------------------------------
   CHECK FOR EMPTY FUNCTION BODIES
   Detects functions whose body is empty or only returns
   null/undefined with no real logic.
--------------------------------------------------------- */
function hasEmptyFunctionBody(code: string, funcName: string): boolean {
  // Match function funcName(...) { ... }
  const pattern = new RegExp(`function\\s+${funcName}\\s*\\([^)]*\\)\\s*\\{([^}]*)\\}`, "s");
  const match = code.match(pattern);
  if (!match) return false;

  const body = (match[1] ?? "").trim();
  if (!body) return true;

  // Body that only returns null/undefined
  if (/^\s*return\s+(null|undefined)\s*;?\s*$/.test(body)) return true;

  // Body that only has comments
  const withoutComments = body
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .trim();
  if (!withoutComments) return true;

  return false;
}

/* =========================================================
   MAIN VALIDATOR
========================================================= */
export function validateCode(code: string, funcName: string = "solve"): ValidationResult {
  const errors: string[] = [];

  if (!code || !code.trim()) {
    return { valid: false, errors: ["No code was generated. The response was empty."] };
  }

  // 1. Check that solve() function exists
  const funcExistsPattern = new RegExp(
    `(?:function\\s+${funcName}\\s*\\(|(?:const|let|var)\\s+${funcName}\\s*=\\s*(?:async\\s+)?(?:function|\\(|[a-zA-Z_$]))`,
    "m",
  );
  if (!funcExistsPattern.test(code)) {
    errors.push(
      `The function "${funcName}" is not defined in the code. ` +
        `You MUST define: function ${funcName}(...) { ... }`,
    );
  }

  // 2. Check syntax validity
  try {
    new Function(code);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    errors.push(`Syntax error in generated code: ${msg}`);
  }

  // 3. Check for undefined function references
  const definedFuncs = extractDefinedFunctions(code);
  const calledFuncs = extractCalledFunctions(code);

  const undefinedCalls: string[] = [];
  for (const called of calledFuncs) {
    if (!definedFuncs.has(called) && !BUILTIN_GLOBALS.has(called)) {
      undefinedCalls.push(called);
    }
  }
  if (undefinedCalls.length > 0) {
    errors.push(
      `The following functions are called but never defined: ${undefinedCalls.join(", ")}. ` +
        `You MUST include the complete implementation of every helper function. ` +
        `Do NOT assume any function exists — define ALL of them in your code.`,
    );
  }

  // 4. Check for TODOs and placeholders
  for (const pattern of PLACEHOLDER_PATTERNS) {
    if (pattern.test(code)) {
      errors.push(
        `The code contains a placeholder or TODO comment. ` +
          `Remove all placeholders and provide the complete implementation.`,
      );
      break; // one error is enough
    }
  }

  // 5. Check for empty function body on the main function
  if (hasEmptyFunctionBody(code, funcName)) {
    errors.push(
      `The function "${funcName}" has an empty body or only returns null. ` +
        `You MUST implement the complete algorithm logic inside the function.`,
    );
  }

  // 6. Check code is executable (doesn't crash on load)
  try {
    const sandbox: Record<string, unknown> = {};
    vm.runInNewContext(code, sandbox, { timeout: 3000 });

    // Verify the function actually exists in the sandbox
    if (typeof sandbox[funcName] !== "function") {
      // Only add if we haven't already flagged it in step 1
      if (!errors.some((e) => e.includes(`"${funcName}" is not defined`))) {
        errors.push(
          `The function "${funcName}" was not found after executing the code. ` +
            `Make sure it is defined at the top level (not inside another function).`,
        );
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // Only add if not already flagged as syntax error
    if (!errors.some((err) => err.includes("Syntax error"))) {
      errors.push(`Code crashes on load: ${msg}`);
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
