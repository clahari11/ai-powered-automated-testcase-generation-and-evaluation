import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  callAIWithMeta,
  getCurrentModel,
  getSupportedModels,
  normalizeModel,
  MODEL_UNAVAILABLE_MESSAGE,
  type LlmCallRecord,
} from "./llm-client.server";
import { validateCode } from "./code-validator";
import { validatePython } from "./python-validator.server";
import { parseSuggestions } from "./suggestions";
import { normalizeExpectedOutput } from "./code-generation";

/* -----------------------------
   JSON TYPE SAFETY
----------------------------- */
type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

const jsonSchema: z.ZodType<Json> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonSchema),
    z.record(z.string(), jsonSchema),
  ]),
);

/* -----------------------------
   DEEP EQUALITY (inline — used for JS in-loop test comparison)
   Handles: numbers, strings, booleans, null, arrays, nested arrays, objects.
----------------------------- */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (a === undefined || b === undefined) return false;
  if (typeof a !== typeof b) {
    // Allow numeric coercion: number 5 vs string "5" → false (strict)
    return false;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, i) => deepEqual(item, (b as unknown[])[i]));
  }
  if (typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const aKeys = Object.keys(a as Record<string, unknown>).sort();
    const bKeys = Object.keys(b as Record<string, unknown>).sort();
    if (aKeys.join(",") !== bKeys.join(",")) return false;
    return aKeys.every((k) =>
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
    );
  }
  return false;
}

/* -----------------------------
   AGGRESSIVE JSON CLEANUP
----------------------------- */
function cleanJsonString(raw: string): string {
  let s = raw;
  s = s.replace(/\/\/[^\n]*/g, "");
  s = s.replace(/,\s*([}\]])/g, "$1");
  s = s.replace(/:\s*undefined/g, ": null");
  s = s.replace(/([{,]\s*)([a-zA-Z_]\w*)\s*:/g, '$1"$2":');
  s = s.replace(/:\s*'([^']*)'/g, ': "$1"');
  s = s.replace(/\[\s*'([^']*)'/g, '["$1"');
  s = s.replace(/,\s*'([^']*)'/g, ', "$1"');
  s = s.replace(/'([^']*?)'\s*]/g, '"$1"]');
  s = s.replace(/'([^']*?)'\s*,/g, '"$1",');
  return s;
}

/* -----------------------------
   JSON PARSER (ROBUST)
----------------------------- */
function safeParse<T>(raw: string, fallback: T): T {
  if (!raw || typeof raw !== "string") return fallback;

  // Remove markdown fences
  const cleaned = raw
    .replace(/```(?:json|javascript|js|python|py)?\s*/gi, "")
    .replace(/```\s*/g, "")
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    /* continue */
  }

  const objMatch = cleaned.match(/\{[\s\S]*\}/);
  if (objMatch) {
    try {
      return JSON.parse(objMatch[0]) as T;
    } catch {
      /* continue */
    }
    try {
      return JSON.parse(cleanJsonString(objMatch[0])) as T;
    } catch (e) {
      console.log("[safeParse] cleanup parse failed:", (e as Error).message?.slice(0, 100));
    }
  }

  const arrMatch = cleaned.match(/\[[\s\S]*\]/);
  if (arrMatch) {
    try {
      return JSON.parse(arrMatch[0]) as T;
    } catch {
      /* continue */
    }
    try {
      return JSON.parse(cleanJsonString(arrMatch[0])) as T;
    } catch {
      /* continue */
    }
  }

  console.log("[safeParse] ALL attempts failed. Raw (first 400):", raw.slice(0, 400));
  return fallback;
}

function getFunctionName(signature: string, fallback: string): string {
  const match = signature.match(/^([a-zA-Z_$][0-9a-zA-Z_$]*)\s*\(/);
  return match?.[1] ?? fallback;
}

/**
 * Check if a code block contains the target function definition.
 * Handles both JavaScript and Python function patterns.
 */
function tryExtractExecutableCode(
  candidate: string,
  funcName: string,
  language: string = "javascript",
): string | null {
  const normalized = candidate.trim();
  if (!normalized) return null;

  let funcPattern: RegExp;

  if (language === "python") {
    funcPattern = new RegExp(`^def\\s+${funcName}\\s*\\(`, "m");
  } else {
    funcPattern = new RegExp(
      `(?:function\\s+${funcName}\\s*\\(|(?:const|let|var)\\s+${funcName}\\s*=\\s*(?:async\\s+)?(?:function|\\(|[a-zA-Z_$]))`,
      "m",
    );
  }

  if (funcPattern.test(normalized)) {
    return normalized;
  }

  return null;
}

/**
 * Extracts the executable portion of LLM output, prioritizing markdown code blocks.
 * Language-aware: checks for the correct function definition pattern.
 */
export function extractExecutableCode(
  raw: string,
  signature: string,
  funcName: string,
  language: string = "javascript",
): string {
  const targetName = getFunctionName(signature, funcName);
  const rawText = raw || "";

  // 1. Try markdown code blocks first
  const codeBlocks = [
    ...rawText.matchAll(/```(?:javascript|js|typescript|ts|python|py)?\s*\n?([\s\S]*?)```/gim),
  ]
    .map((match) => (match[1] ?? "").trim())
    .filter(Boolean);

  const candidates = [...codeBlocks, rawText];
  for (const candidate of candidates) {
    let cleaned = candidate
      .replace(/```(?:javascript|js|typescript|ts|python|py)?\s*/gim, "")
      .replace(/```/gim, "")
      .replace(/\n\s*(?:here(?:'s| is) (?:the )?code|explanation\s*:|this (?:function|code|solution)|the (?:function|code|solution)|note\s*:)[\s\S]*$/i, "")
      .trim();

    const startPattern = language === "python"
      ? /^\s*(?=(?:from\s+math\s+import|import\s+math|def\s+|#))/m
      : /^\s*(?=(?:import\s+|(?:async\s+)?function\s+|(?:const|let|var)\s+|\/\/|\/\*))/m;
    const codeStart = cleaned.search(startPattern);
    if (codeStart > 0) cleaned = cleaned.slice(codeStart).trim();

    if (!tryExtractExecutableCode(cleaned, targetName, language)) {
      const topLevelFunctions = language === "python"
        ? [...cleaned.matchAll(/^def\s+([a-zA-Z_$][\w$]*)\s*\(/gm)]
        : [...cleaned.matchAll(/^(?:async\s+)?function\s+([a-zA-Z_$][\w$]*)\s*\(|^(?:const|let|var)\s+([a-zA-Z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function|\([^\n]*\)\s*=>|[a-zA-Z_$][\w$]*\s*=>)/gm)];
      if (topLevelFunctions.length === 1) {
        const match = topLevelFunctions[0];
        const functionName = match?.[1] ?? match?.[2];
        if (functionName) {
          const declarationPattern = language === "python"
            ? new RegExp(`(^\\s*def\\s+)${functionName}(?=\\s*\\()`, "m")
            : new RegExp(`(^\\s*(?:(?:async\\s+)?function\\s+|(?:const|let|var)\\s+))${functionName}(?=\\s*(?:\\(|=))`, "m");
          cleaned = cleaned.replace(
            declarationPattern,
            `$1${targetName}`,
          );
        }
      }
    }

    if (tryExtractExecutableCode(cleaned, targetName, language)) return cleaned;
  }

  return rawText.trim();
}

/* =========================================================
   PROBLEM TYPE DETECTOR
========================================================= */
type ProblemSignature = {
  type: string;
  /** Number of top-level arguments expected by solve() */
  paramCount: number;
  signature: string;
  argNames: string;
  exampleCall: string;
  exampleInput: string;
  emptyInput: string;
  singleInput: string;
  description: string;
  fallbackRequirements: string[];
};

function detectProblemSignature(problem: string, requirements: string[]): ProblemSignature {
  const text = (problem + " " + requirements.join(" ")).toLowerCase();

  // ---- MATRIX / 2D ARRAY ----
  if (/matrix|2d\s*array|grid|row.*col|spiral/.test(text)) {
    return {
      type: "matrix",
      paramCount: 1,
      signature: "solve(matrix)",
      argNames: "matrix",
      exampleCall: "solve([[1,2],[3,4]])",
      exampleInput: "[[[1,2],[3,4]]]",
      emptyInput: "[[[]]]",
      singleInput: "[[[5]]]",
      description: "a 2D array (matrix)",
      fallbackRequirements: [
        "The function takes a 2D array (matrix) as input",
        "Process the matrix and return the result",
        "Handle empty matrix input",
        "Handle single-element matrix",
      ],
    };
  }

  // ---- TWO ARRAYS ----
  if (/two arrays?|merge.*arrays?|intersect.*array|union.*array|combine.*list/.test(text)) {
    return {
      type: "two_arrays",
      paramCount: 2,
      signature: "solve(arr1, arr2)",
      argNames: "arr1, arr2",
      exampleCall: "solve([1, 2, 3], [2, 3, 4])",
      exampleInput: "[[1, 2, 3], [2, 3, 4]]",
      emptyInput: "[[], []]",
      singleInput: "[[1], [1]]",
      description: "two array arguments",
      fallbackRequirements: [
        "The function takes two arrays as input",
        "Process both arrays and return the combined/computed result",
        "Handle empty arrays",
        "Handle arrays with different lengths",
      ],
    };
  }

  // ---- ARRAY + NUMBER (search / kth) ----
  if (
    (/kth|target|rotate.*by|element.*at|index.*of|search.*in|find.*in/.test(text) &&
      /array|list/.test(text)) ||
    /linear\s*search|binary\s*search/.test(text)
  ) {
    return {
      type: "array_and_target",
      paramCount: 2,
      signature: "solve(arr, target)",
      argNames: "arr, target",
      exampleCall: "solve([1, 3, 5, 7, 9], 5)",
      exampleInput: "[[1, 3, 5, 7, 9], 5]",
      emptyInput: "[[], 0]",
      singleInput: "[[5], 5]",
      description: "an array and a target value",
      fallbackRequirements: [
        "The function takes an array and a target value as input",
        "Search for or use the target value with the array",
        "Return the result (index, boolean, or computed value)",
        "Return -1 or null if target is not found",
        "Handle empty array input",
        "Handle single-element array",
      ],
    };
  }

  // ---- TWO NUMBERS ----
  if (
    (/add|sum|subtract|multiply|product|divide|gcd|lcm|greatest.*common|least.*common|hcf|power|swap/.test(
      text,
    ) &&
      /two|pair|2/.test(text) &&
      !/array|list|string/.test(text)) ||
    /\btwo\s+number/.test(text)
  ) {
    return {
      type: "two_numbers",
      paramCount: 2,
      signature: "solve(a, b)",
      argNames: "a, b",
      exampleCall: "solve(12, 8)",
      exampleInput: "[12, 8]",
      emptyInput: "[0, 0]",
      singleInput: "[1, 1]",
      description: "two number arguments",
      fallbackRequirements: [
        "The function takes two numbers as input",
        "Perform the required operation on both numbers",
        "Return the computed result as a number",
        "Handle zero and negative numbers",
      ],
    };
  }

  // ---- SINGLE NUMBER ----
  if (
    /factorial|fibonacci|fib\b|prime|perfect\s*number|armstrong|palindrome.*number|digit|square\s*root|nth\s+(term|number)|even.*odd|odd.*even|count.*digit|reverse.*number|sum.*digit|leap\s*year|positive.*negative/.test(
      text,
    ) &&
    !/array|list|string/.test(text)
  ) {
    return {
      type: "single_number",
      paramCount: 1,
      signature: "solve(n)",
      argNames: "n",
      exampleCall: "solve(10)",
      exampleInput: "[10]",
      emptyInput: "[0]",
      singleInput: "[1]",
      description: "a single number",
      fallbackRequirements: [
        "The function takes a single number as input",
        "Compute and return the result",
        "Handle zero as input",
        "Handle negative numbers if applicable",
      ],
    };
  }

  // ---- TWO STRINGS ----
  if (
    /anagram|common.*(substring|prefix|suffix)|compare.*string|two\s+string|concatenat/.test(text)
  ) {
    return {
      type: "two_strings",
      paramCount: 2,
      signature: "solve(str1, str2)",
      argNames: "str1, str2",
      exampleCall: 'solve("listen", "silent")',
      exampleInput: '["listen", "silent"]',
      emptyInput: '["", ""]',
      singleInput: '["a", "a"]',
      description: "two string arguments",
      fallbackRequirements: [
        "The function takes two strings as input",
        "Compare or process both strings",
        "Return the result (boolean, string, or number)",
        "Handle empty strings",
      ],
    };
  }

  // ---- SINGLE STRING ----
  if (
    /string|palindrome|reverse.*str|vowel|consonant|parenthes|bracket|balanced|word.*count|uppercase|lowercase|caesar|cipher|compress|substring|charAt|character|capitalize|trim|truncat/.test(
      text,
    ) &&
    !/array|list|sort|search/.test(text)
  ) {
    return {
      type: "single_string",
      paramCount: 1,
      signature: "solve(str)",
      argNames: "str",
      exampleCall: 'solve("hello world")',
      exampleInput: '["hello world"]',
      emptyInput: '[""]',
      singleInput: '["a"]',
      description: "a single string",
      fallbackRequirements: [
        "The function takes a single string as input",
        "Process the string and return the result",
        "Handle empty string input",
        "Handle single character input",
      ],
    };
  }

  // ---- ARRAY OF STRINGS ----
  if (/array.*string|list.*word|longest.*word|group.*anagram|sort.*word|sort.*string/.test(text)) {
    return {
      type: "string_array",
      paramCount: 1,
      signature: "solve(arr)",
      argNames: "arr",
      exampleCall: 'solve(["banana", "apple", "cherry"])',
      exampleInput: '[["banana", "apple", "cherry"]]',
      emptyInput: "[[]]",
      singleInput: '[["hello"]]',
      description: "an array of strings",
      fallbackRequirements: [
        "The function takes an array of strings as input",
        "Process the array and return the result",
        "Handle empty array",
        "Handle array with single element",
      ],
    };
  }

  // ---- DEFAULT: SINGLE ARRAY OF NUMBERS ----
  return {
    type: "single_array",
    paramCount: 1,
    signature: "solve(arr)",
    argNames: "arr",
    exampleCall: "solve([5, 3, 8, 1, 2, 9, 4])",
    exampleInput: "[[5, 3, 8, 1, 2, 9, 4]]",
    emptyInput: "[[]]",
    singleInput: "[[42]]",
    description: "an array of numbers",
    fallbackRequirements: [
      "The function takes an array of numbers as input",
      "Implement: " + problem,
      "Return the correct result (array, number, or boolean as appropriate)",
      "Handle empty array input",
      "Handle single-element array",
      "Handle arrays with duplicate values",
    ],
  };
}

/* =========================================================
   TEST INPUT NORMALIZATION
   Ensures each test case has the correct number of top-level arguments.
   Called AFTER LLM generation to fix structural errors.
========================================================= */
function normalizeTestInputForSig(input: Json[], sig: ProblemSignature): Json[] {
  const expected = sig.paramCount;

  // Already correct length — trust it
  if (input.length === expected) return input;

  if (expected === 1) {
    // Single-param function: the whole input array should be wrapped as one arg
    // e.g., [1, 2, 3] → [[1, 2, 3]]  for solve(arr)
    // But NOT if it's already wrapped: [[1,2,3]] → [[1,2,3]]
    if (
      (sig.type === "single_array" || sig.type === "string_array" || sig.type === "matrix") &&
      input.length !== 1
    ) {
      return [input];
    }
    // For single_number / single_string: input should be [value], if length > 1 wrap it
    if ((sig.type === "single_number" || sig.type === "single_string") && input.length > 1) {
      console.warn(
        "[normalizeTestInputForSig] single-param fn got multiple inputs — keeping first:",
        input[0],
      );
      return input[0] === undefined ? input : [input[0]];
    }
    return input;
  }

  if (expected === 2) {
    // two_numbers, two_strings, array_and_target, two_arrays
    if (input.length === 0) {
      // Restore example input
      return safeParse<Json[]>(sig.exampleInput, input);
    }
    if (input.length > 2) {
      // LLM gave too many args — keep first two
      console.warn("[normalizeTestInputForSig] 2-param fn got", input.length, "inputs — trimming");
      const first = input[0];
      const second = input[1];
      return first === undefined || second === undefined ? input : [first, second];
    }
    return input; // length 1 — keep as-is (LLM may have wrapped differently)
  }

  return input;
}

/* =========================================================
   MODEL RESOLUTION — never silently fall back to another model
========================================================= */
function resolveModel(model: string | undefined): string {
  if (!model) return getCurrentModel();
  const normalized = normalizeModel(model);
  if (!normalized) {
    throw new Error(`${MODEL_UNAVAILABLE_MESSAGE} (unsupported model: ${model})`);
  }
  return normalized;
}

/* =========================================================
   APPROVED SIGNATURE IS AUTHORITATIVE
   Builds the ProblemSignature descriptor from the signature approved
   during requirement refinement, instead of re-detecting the problem.
========================================================= */
function parseParams(signature: string): string[] {
  const m = signature.match(/\(([^)]*)\)/);
  if (!m) return [];
  return (m[1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function exampleValueForParam(name: string): Json {
  const n = name.toLowerCase();
  if (/^matrix|grid/.test(n)) return [[1, 2], [3, 4]];
  if (/^(arr|nums|numbers|list|items|values)/.test(n)) return [5, 3, 8, 1, 2];
  if (/^(str|s|text|word|sentence)/.test(n)) return "hello";
  return 5;
}

function emptyValueForParam(name: string): Json {
  const n = name.toLowerCase();
  if (/^matrix|grid/.test(n)) return [];
  if (/^(arr|nums|numbers|list|items|values)/.test(n)) return [];
  if (/^(str|s|text|word|sentence)/.test(n)) return "";
  return 0;
}

function singleValueForParam(name: string): Json {
  const n = name.toLowerCase();
  if (/^matrix|grid/.test(n)) return [[1]];
  if (/^(arr|nums|numbers|list|items|values)/.test(n)) return [5];
  if (/^(str|s|text|word|sentence)/.test(n)) return "a";
  return 1;
}

function describeParam(name: string): string {
  const n = name.toLowerCase();
  if (/^matrix|grid/.test(n)) return `${name} - 2D array (matrix) of numbers`;
  if (/^(arr|nums|numbers|list|items|values)/.test(n)) return `${name} - array of numbers`;
  if (/^(str|s|text|word|sentence)/.test(n)) return `${name} - string`;
  return `${name} - number`;
}

/**
 * Build the signature descriptor used by test generation.
 * The APPROVED signature (from refinement) wins over any re-detection.
 */
function buildSigDescriptor(
  approvedSignature: string | undefined,
  approvedArgNames: string | undefined,
  detected: ProblemSignature,
): ProblemSignature {
  if (!approvedSignature) return detected;

  const cleanSig = approvedSignature
    .replace(/^function\s+/, "")
    .replace(/^def\s+/, "")
    .replace(/:$/, "")
    .replace(/\s*\{[\s\S]*/, "")
    .trim();

  const params = parseParams(cleanSig);
  if (params.length === 0) return detected;

  // If the approved signature agrees with the detector, reuse the rich detector info.
  if (params.length === detected.paramCount && cleanSig === detected.signature) return detected;

  const exampleArgs = params.map(exampleValueForParam);
  const emptyArgs = params.map(emptyValueForParam);
  const singleArgs = params.map(singleValueForParam);
  const firstIsArray = Array.isArray(exampleArgs[0]);

  return {
    type:
      params.length === 1 && firstIsArray
        ? "single_array"
        : params.length === 1
          ? typeof exampleArgs[0] === "string"
            ? "single_string"
            : "single_number"
          : "custom",
    paramCount: params.length,
    signature: cleanSig,
    argNames: approvedArgNames || params.join(", "),
    exampleCall: `solve(${exampleArgs.map((a) => JSON.stringify(a)).join(", ")})`,
    exampleInput: JSON.stringify(exampleArgs),
    emptyInput: JSON.stringify(emptyArgs),
    singleInput: JSON.stringify(singleArgs),
    description: params.map(describeParam).join("; "),
    fallbackRequirements: detected.fallbackRequirements,
  };
}

/* =========================================================
   DETERMINISTIC ORACLES
   Used ONLY to validate/repair AI-produced expected outputs for the
   well-known benchmark problems. Applied identically for every model,
   so the comparison stays fair. Invalid AI output is still recorded.
========================================================= */
type Oracle = (args: Json[]) => Json | undefined;

function getOracle(problem: string, requirements: string[]): Oracle | null {
  const text = (problem + " " + requirements.join(" ")).toLowerCase();

  if (/bubble\s*sort|sort\s+(an?\s+)?array|sort\s+the\s+array/.test(text)) {
    return (args) => {
      const arr = args[0];
      if (!Array.isArray(arr) || !arr.every((v) => typeof v === "number")) return undefined;
      return [...(arr as number[])].sort((a, b) => a - b);
    };
  }

  if (/sum\s+of\s+(an?\s+)?(the\s+)?array|array\s+sum|sum\s+all\s+elements/.test(text)) {
    return (args) => {
      const arr = args[0];
      if (!Array.isArray(arr) || !arr.every((v) => typeof v === "number")) return undefined;
      return (arr as number[]).reduce((a, b) => a + b, 0);
    };
  }

  if (/factorial/.test(text)) {
    return (args) => {
      const n = args[0];
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 170) return undefined;
      let result = 1;
      for (let value = 2; value <= n; value++) result *= value;
      return result;
    };
  }

  if (/palindrome/.test(text) && /string/.test(text)) {
    return (args) => {
      const s = args[0];
      if (typeof s !== "string") return undefined;
      const cleaned = s.toLowerCase().replace(/[^a-z0-9]/g, "");
      return cleaned === [...cleaned].reverse().join("");
    };
  }

  if (/prime/.test(text)) {
    return (args) => {
      const n = args[0];
      if (typeof n !== "number" || !Number.isInteger(n)) return undefined;
      if (n < 2) return false;
      for (let i = 2; i * i <= n; i++) if (n % i === 0) return false;
      return true;
    };
  }

  if (/fibonacci|nth\s+fib/.test(text)) {
    return (args) => {
      const n = args[0];
      if (typeof n !== "number" || !Number.isInteger(n) || n < 0 || n > 60) return undefined;
      let a = 0;
      let b = 1;
      for (let i = 0; i < n; i++) {
        const t = a + b;
        a = b;
        b = t;
      }
      return a;
    };
  }

  if (/add\s+two\s+numbers|sum\s+of\s+two\s+numbers/.test(text)) {
    return (args) => {
      if (args.length !== 2) return undefined;
      if (typeof args[0] !== "number" || typeof args[1] !== "number") return undefined;
      return (args[0] as number) + (args[1] as number);
    };
  }

  return null;
}

/**
 * Canonical coverage cases (normal / boundary / edge) for the benchmark
 * problems, so every model is evaluated against the same minimum coverage.
 */
function canonicalInputs(problem: string, requirements: string[]): Json[][] {
  const text = (problem + " " + requirements.join(" ")).toLowerCase();

  if (/bubble\s*sort|sort\s+(an?\s+)?array|sort\s+the\s+array/.test(text)) {
    return [
      [[5, 3, 8, 1, 2]],
      [[1, 2, 3, 4, 5]],
      [[5, 4, 3, 2, 1]],
      [[]],
      [[5]],
      [[4, 2, 2, 5, 1, 4]],
    ];
  }
  return [];
}

function describeCanonical(input: Json[]): string {
  const arr = input[0];
  if (Array.isArray(arr)) {
    if (arr.length === 0) return "Empty array";
    if (arr.length === 1) return "Single element array";
    const nums = arr as number[];
    const sorted = [...nums].sort((a, b) => a - b);
    if (JSON.stringify(nums) === JSON.stringify(sorted)) return "Already sorted array";
    if (JSON.stringify(nums) === JSON.stringify([...sorted].reverse()))
      return "Reverse sorted array";
    if (new Set(nums).size !== nums.length) return "Array with duplicate values";
    return "Normal unsorted array";
  }
  return "Test case";
}

/* =========================================================
   1. REFINE PROBLEM
========================================================= */
export const refineProblem = createServerFn({ method: "POST" })
  .validator(
    z.object({
      problem: z.string().min(3),
      language: z.string().optional(),
      model: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const language = (data.language || "javascript").toLowerCase();
    const activeModel = resolveModel(data.model);
    const llmCalls: LlmCallRecord[] = [];

    // CRITICAL: Classify the problem FIRST to get a deterministic signature
    const sig = detectProblemSignature(data.problem, []);

    const langLabel = language === "python" ? "Python" : "JavaScript";

    const exampleSig = sig.signature;
    const exampleArgNames = sig.argNames;
    const paramSpec = parseParams(sig.signature).map(describeParam);

    const systemPrompt = [
      `You extract requirements from a ${langLabel} programming problem and determine its function signature.`,
      "Reply with ONLY a JSON object. No other text.",
      "",
      "CRITICAL CONSTRAINT:",
      `The function signature HAS BEEN PRE-DETERMINED based on the problem type.`,
      `You MUST use EXACTLY this signature: ${exampleSig}`,
      `The argNames MUST be: ${exampleArgNames}`,
      `Do NOT change the signature. Do NOT rename the function. It MUST be: solve`,
      "",
      "Example:",
      `Input: "Add two numbers"`,
      `Output: {"title":"Add Two Numbers","requirements":["The function takes two numbers a and b as input","Returns the sum of a and b","Handles negative numbers and zero"],"signature":"solve(a, b)","argNames":"a, b"}`,
      "",
      "Another example:",
      `Input: "Sort an array using bubble sort"`,
      `Output: {"title":"Bubble Sort","requirements":["The function takes an array of numbers as input","Sorts the array in ascending order using bubble sort algorithm","Returns the sorted array","Handles empty arrays and single-element arrays"],"signature":"solve(arr)","argNames":"arr"}`,
      "",
      `For THIS problem, the signature is pre-determined as: ${exampleSig}`,
      "Generate 3-5 clear, specific requirements that match this exact signature.",
    ].join("\n");

    const userPrompt = `Input: "${data.problem}"\nOutput:`;

    // Structured function specification, always appended (authoritative).
    const specLines = [
      `Function Name: solve`,
      `Parameters: ${paramSpec.map((p, i) => `${i + 1}. ${p}`).join("; ") || "none"}`,
    ].join(" | ");

    let raw = "";
    try {
      const { content, meta } = await callAIWithMeta(systemPrompt, userPrompt, true, {
        model: activeModel,
        temperature: 0.2,
      });
      raw = content;
      llmCalls.push({ step: "requirementRefinement", ...meta });
      console.log("[refineProblem] raw:", raw?.slice(0, 500));
    } catch (err) {
      // Do NOT hide model failures — surface them to the user.
      throw new Error((err as Error).message);
    }

    const parsed = safeParse<{
      title?: string;
      requirements?: string[];
      signature?: string;
      argNames?: string;
    }>(raw, {});

    const refinementSuccess = Boolean(parsed.requirements && parsed.requirements.length > 0);

    const finalRequirements = refinementSuccess
      ? (parsed.requirements as string[])
      : sig.fallbackRequirements;

    return {
      title: parsed.title || data.problem,
      requirements: [...finalRequirements, specLines],
      // CRITICAL: Always use the classifier's signature — never the LLM override
      signature: sig.signature,
      argNames: sig.argNames,
      paramCount: sig.paramCount,
      model: activeModel,
      language,
      metrics: {
        refinementSuccess,
        signatureFromModel: parsed.signature ?? null,
        signatureCorrect: (parsed.signature ?? sig.signature) === sig.signature,
        paramCountCorrect: parseParams(parsed.signature ?? sig.signature).length === sig.paramCount,
        llmCalls,
        llmTimeMs: llmCalls.reduce((s, c) => s + c.latencyMs, 0),
      },
    };
  });

/* -----------------------------
   TOLERANT TEST-ARRAY EXTRACTOR
   Handles both {"tests":[...]} and a bare [...] response.
----------------------------- */
function extractTestsArray(raw: string): unknown[] {
  const parsed = safeParse<unknown>(raw, null as unknown);
  if (Array.isArray(parsed)) return parsed;
  if (
    parsed &&
    typeof parsed === "object" &&
    Array.isArray((parsed as { tests?: unknown[] }).tests)
  ) {
    return (parsed as { tests: unknown[] }).tests;
  }
  return [];
}

/* =========================================================
   2. GENERATE TESTS
========================================================= */
export const generateTests = createServerFn({ method: "POST" })
  .validator(
    z.object({
      problem: z.string(),
      requirements: z.array(z.string()),
      signature: z.string().optional(),
      argNames: z.string().optional(),
      language: z.string().optional(),
      model: z.string().optional(),
    }),
  )
  .handler(async ({ data }) => {
    const language = (data.language || "javascript").toLowerCase();
    const activeModel = resolveModel(data.model);
    const llmCalls: LlmCallRecord[] = [];

    const detected = detectProblemSignature(data.problem, [data.problem]);
    // The APPROVED signature from refinement is authoritative — no re-detection.
    const detectedSig = buildSigDescriptor(data.signature, data.argNames, detected);
    const functionSignature = detectedSig.signature;
    const paramCount = detectedSig.paramCount;

    const langLabel = language === "python" ? "Python" : "JavaScript";
    const funcDef =
      language === "python" ? `def ${functionSignature}:` : `function ${functionSignature}`;

    const inputFormatExamples = buildInputFormatExamples(detectedSig);

    const systemPrompt = [
      `You generate test cases for a ${langLabel} function.`,
      'Reply with ONLY a JSON object containing a "tests" array. No other text.',
      "",
      `The function signature is: ${funcDef}`,
      `This function takes EXACTLY ${paramCount} argument(s): ${detectedSig.description}.`,
      "",
      "MANDATORY INPUT FORMAT RULES:",
      `- The "input" field must be a JSON array of exactly ${paramCount} argument(s).`,
      ...inputFormatExamples,
      `- NEVER invent extra arguments (for example a search target) that are not in the signature.`,
      `- Test cases MUST be about THIS problem only.`,
      "",
      "RULES:",
      "- Generate exactly 5-6 test cases.",
      '- Each test must include: "description", "category", "input", "expectedOutput".',
      '- "category" is one of: "Normal Case", "Boundary Case", "Edge Case", "Exceptional Case".',
      "- Cover normal cases, boundary cases and edge cases relevant to this problem.",
      "- Each 'description' must be specific and meaningful (NOT 'Test 1' or 'Test case').",
      "- Calculate expectedOutput MANUALLY from the given input. It must be logically correct.",
      language === "python"
        ? "- Expected values must be valid JSON types (lists, ints, strings, booleans, null for None)."
        : "- Expected values must be valid JSON types (arrays, numbers, strings, booleans, null).",
      "",
      'Reply in exactly this shape: {"tests":[{"description":"...","category":"Normal Case","input":[...],"expectedOutput":...}]}',
      "No other text, no markdown fences.",
    ].join("\n");

    const reqList = data.requirements
      .filter(Boolean)
      .map((r: string, i: number) => i + 1 + ". " + r)
      .join("\n");

    const userPrompt = [
      "Problem: " + data.problem,
      "Requirements:",
      reqList,
      "",
      "Generate test cases as JSON.",
    ].join("\n");

    let raw = "";
    try {
      const { content, meta } = await callAIWithMeta(systemPrompt, userPrompt, true, {
        model: activeModel,
        temperature: 0.2,
      });
      raw = content;
      llmCalls.push({ step: "testGeneration", ...meta });
    } catch (err) {
      throw new Error((err as Error).message);
    }

    const draftTests = extractTestsArray(raw);
    console.log("[generateTests] draft count:", draftTests.length);

    // --- REFLECTION PASS ---
    const reflectionSystem = [
      `You review and correct test cases for a ${langLabel} function.`,
      `The target function is: ${funcDef}`,
      `This function takes EXACTLY ${paramCount} argument(s).`,
      `The "input" array must have EXACTLY ${paramCount} element(s).`,
      "",
      "CRITICAL CHECKS:",
      `1. Each test's "input" must be an array of EXACTLY ${paramCount} item(s).`,
      ...inputFormatExamples,
      `2. Each "expectedOutput" must be manually verified as correct for its input.`,
      "3. Remove any test that does not belong to this problem.",
      "4. Do NOT change passing tests. Only fix incorrect ones.",
      "",
      'Reply with ONLY: {"tests":[{"description":"...","category":"...","input":[...],"expectedOutput":...}]}',
      "No other text, no markdown fences.",
    ].join("\n");

    const reflectionUser = [
      "Problem: " + data.problem,
      "Requirements:",
      reqList,
      "",
      "Draft Tests:",
      raw,
      "",
      "Return the corrected test cases as JSON.",
    ].join("\n");

    let refinedRaw = "";
    try {
      const { content, meta } = await callAIWithMeta(reflectionSystem, reflectionUser, true, {
        model: activeModel,
        temperature: 0.2,
      });
      refinedRaw = content;
      llmCalls.push({ step: "testReflection", ...meta });
    } catch {
      console.error("[generateTests] Reflection failed, using draft tests");
    }

    const reflectedTests = refinedRaw ? extractTestsArray(refinedRaw) : [];
    console.log("[generateTests] reflected count:", reflectedTests.length);

    const finalRawTests = reflectedTests.length > 0 ? reflectedTests : draftTests;
    const generatedCount = finalRawTests.length;

    // --- NORMALIZE ---
    const normalizedTests = finalRawTests
      .filter(
        (t): t is Record<string, unknown> =>
          t !== null && typeof t === "object" && !Array.isArray(t),
      )
      .map((t, index) => {
        let description =
          typeof t["description"] === "string" && t["description"].trim() ? t["description"].trim() : "";
        if (!description) description = `Test Case #${index + 1}`;

        const category =
          typeof t["category"] === "string" && t["category"].trim() ? t["category"].trim() : "Normal Case";

        let input: Json[] = [];
        if (Array.isArray(t["input"])) {
          input = t["input"] as Json[];
        } else if (t["input"] !== undefined && t["input"] !== null) {
          input = [t["input"] as Json];
        }

        input = normalizeTestInputForSig(input, detectedSig);

        const expectedOutput: Json =
          "expectedOutput" in t
            ? (t["expectedOutput"] as Json)
            : "expected" in t
              ? (t["expected"] as Json)
              : "output" in t
                ? (t["output"] as Json)
                : null;

        return { description, category, input, expectedOutput };
      });

    // --- VALIDATE (structure + semantics) ---
    const oracle = getOracle(data.problem, data.requirements);
    let invalidCount = 0;
    let expectedOutputCorrections = 0;

    const validatedTests: {
      description: string;
      category: string;
      input: Json[];
      expectedOutput: Json;
    }[] = [];

    for (const t of normalizedTests) {
      const structureValid =
        typeof t.description === "string" &&
        t.description.trim() !== "" &&
        Array.isArray(t.input) &&
        t.input.length === paramCount;

      let expected = t.expectedOutput;
      let semanticValid = expected !== undefined;

      if (oracle) {
        const truth = oracle(t.input);
        if (truth !== undefined) {
          if (!deepEqual(truth, expected)) {
            // Impossible / incorrect expected output produced by the model.
            semanticValid = false;
            expected = truth as Json;
            expectedOutputCorrections++;
          }
        }
      }

      if (!structureValid || !semanticValid) invalidCount++;

      if (structureValid) {
        validatedTests.push({ ...t, expectedOutput: expected });
        continue;
      }

      // Structurally broken → ask the model to correct it (same model, no fallback).
      console.log("[generateTests] Regenerating invalid test case:", JSON.stringify(t));
      const retrySystem = [
        `You are an expert ${langLabel} engineer correcting an invalid test case.`,
        `The target function is: ${funcDef}`,
        `This function takes EXACTLY ${paramCount} argument(s).`,
        `The "input" must be an array of exactly ${paramCount} element(s).`,
        ...inputFormatExamples,
        `Calculate the expectedOutput MANUALLY so it is correct for the input.`,
        `Reply with ONLY: {"description":"...","category":"...","input":[...],"expectedOutput":...}`,
        "No other text, no markdown fences.",
      ].join("\n");

      const retryUser = [
        "Problem: " + data.problem,
        "Requirements:",
        reqList,
        "",
        "Invalid Test Case:",
        JSON.stringify(t),
        "",
        "Return the corrected test case as JSON.",
      ].join("\n");

      try {
        const { content: retryRaw, meta } = await callAIWithMeta(retrySystem, retryUser, true, {
          model: activeModel,
          temperature: 0.2,
        });
        llmCalls.push({ step: "testCorrection", ...meta });
        const match = retryRaw.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          let fixedInput = parsed.input !== undefined ? parsed.input : t.input;
          if (!Array.isArray(fixedInput)) fixedInput = [fixedInput];
          fixedInput = normalizeTestInputForSig(fixedInput as Json[], detectedSig);

          let fixedExpected =
            parsed.expectedOutput !== undefined ? parsed.expectedOutput : parsed.expected;
          if (oracle) {
            const truth = oracle(fixedInput as Json[]);
            if (truth !== undefined && !deepEqual(truth, fixedExpected)) {
              fixedExpected = truth;
              expectedOutputCorrections++;
            }
          }

          if ((fixedInput as Json[]).length === paramCount) {
            validatedTests.push({
              description: parsed.description || t.description || "Test case",
              category: parsed.category || t.category || "Normal Case",
              input: fixedInput as Json[],
              expectedOutput: fixedExpected ?? null,
            });
            continue;
          }
        }
      } catch (e) {
        console.error("Failed to regenerate test case:", e);
      }

      // Last resort — drop structurally invalid tests rather than showing them as valid.
      console.warn("[generateTests] dropping unrecoverable test case");
    }

    // --- MINIMUM COVERAGE (identical for every model) ---
    if (oracle) {
      for (const input of canonicalInputs(data.problem, data.requirements)) {
        if (input.length !== paramCount) continue;
        const exists = validatedTests.some((t) => deepEqual(t.input, input));
        if (exists) continue;
        const truth = oracle(input);
        if (truth === undefined) continue;
        validatedTests.push({
          description: describeCanonical(input),
          category: Array.isArray(input[0]) && (input[0] as Json[]).length <= 1 ? "Edge Case" : "Normal Case",
          input,
          expectedOutput: truth as Json,
        });
      }
    }

    console.log("[generateTests] final count:", validatedTests.length);
    return {
      tests: validatedTests,
      model: activeModel,
      language,
      signature: functionSignature,
      metrics: {
        generatedCount,
        validCount: generatedCount - invalidCount,
        invalidCount,
        expectedOutputCorrections,
        finalCount: validatedTests.length,
        llmCalls,
        llmTimeMs: llmCalls.reduce((s, c) => s + c.latencyMs, 0),
      },
    };
  });

/* =========================================================
   HELPER — build input format examples for prompts
========================================================= */
function buildInputFormatExamples(sig: ProblemSignature): string[] {
  const lines: string[] = [];
  lines.push(`- Correct example: "input": ${sig.exampleInput}  → calls ${sig.exampleCall}`);
  lines.push(`- Empty input example: "input": ${sig.emptyInput}`);
  lines.push(`- Single input example: "input": ${sig.singleInput}`);
  if (sig.paramCount === 1 && (sig.type === "single_array" || sig.type === "string_array")) {
    lines.push(`- IMPORTANT: The array argument MUST be nested inside the input array.`);
    lines.push(`  WRONG: "input": [1, 2, 3]  (this would call solve(1, 2, 3) — INCORRECT)`);
    lines.push(`  CORRECT: "input": [[1, 2, 3]]  (this calls solve([1, 2, 3]) — CORRECT)`);
  }
  return lines;
}

/* =========================================================
   3. GENERATE CODE
   Language-aware pipeline:
   - JavaScript: VM sandbox validation + in-process execution
   - Python: AST validation + subprocess execution
   - Both: max 3 retry attempts with contextual feedback
========================================================= */

/**
 * Builds the system prompt for code generation.
 */
function buildCodeGenSystemPrompt(
  functionSignature: string,
  funcName: string,
  language: string = "javascript",
): string {
  const langUpper = language.charAt(0).toUpperCase() + language.slice(1);
  const example = language === "python"
    ? "def solve(values):\n    total = 0\n    for value in values:\n        total += value\n    return total"
    : "function solve(values) {\n  let total = 0;\n  for (const value of values) total += value;\n  return total;\n}";
  return [
    "You are an expert software engineer.",
    `Selected Programming Language: ${langUpper}`,
    "",
    "Rules:",
    `1. Output only raw ${language} code, with no fences or explanations.`,
    `2. Define exactly one main function with this exact signature: ${functionSignature}; name it solve.`,
    `3. Define every helper you call. Use no imports except Python's math module.`,
    "4. Use the simplest correct approach, with plain loops and no clever tricks.",
    "5. Return the value; never print it.",
    "6. Handle requirement edge cases, including empty input, 0, 1, and negatives where relevant.",
    "7. Use at most one short, one-line comment or docstring.",
    "8. Do not read input or print output.",
    "",
    "Format example for summing an array:",
    example,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Builds a test context string showing expected inputs/outputs.
 * Used in the LLM prompt to give concrete examples of what must pass.
 */
function buildTestContext(
  tests: { description: string; input: Json[]; expectedOutput: Json }[],
  funcName: string,
  language: string = "javascript",
): string {
  if (!tests || tests.length === 0) return "";

  const commentPrefix = language === "python" ? "#" : "//";
  const lines = tests.map((t) => {
    const args = t.input.map((a: Json) => JSON.stringify(a)).join(", ");
    return `  ${funcName}(${args}) == ${JSON.stringify(t.expectedOutput)}  ${commentPrefix} ${t.description}`;
  });
  return "\n\nThese test cases MUST pass:\n" + lines.join("\n");
}

function buildRetryPromptFromValidation(
  originalProblem: string,
  requirements: string,
  testContext: string,
  functionSignature: string,
  previousCode: string,
  validationErrors: string[],
  language: string,
): string {
  return [
    "YOUR PREVIOUS CODE WAS INVALID. Fix the following errors and regenerate.",
    "",
    "VALIDATION ERRORS:",
    ...validationErrors.map((e) => "  ❌ " + e),
    "",
    "PREVIOUS (BROKEN) CODE:",
    "```",
    previousCode,
    "```",
    "",
    "ORIGINAL PROBLEM: " + originalProblem,
    "",
    "REQUIREMENTS:",
    requirements,
    "",
    "FUNCTION SIGNATURE: " + functionSignature,
    testContext,
    "",
    `NOW REGENERATE THE COMPLETE, CORRECT ${language.toUpperCase()} CODE.`,
    "Include ALL helper functions. Do NOT call any function you haven't defined.",
    "Do NOT use markdown code fences. Output ONLY valid code.",
  ].join("\n");
}

function buildRetryPromptFromTestFailures(
  originalProblem: string,
  requirements: string,
  testContext: string,
  functionSignature: string,
  previousCode: string,
  failures: {
    description: string;
    input: Json[];
    expectedOutput: Json;
    actual: unknown;
    error?: string;
  }[],
  language: string,
): string {
  const failureLines = failures.map((f) => {
    const args = f.input.map((a: Json) => JSON.stringify(a)).join(", ");
    if (f.error) {
      return "  ❌ " + f.description + ": solve(" + args + ") threw error: " + f.error;
    }
    return (
      "  ❌ " +
      f.description +
      ": solve(" +
      args +
      ") returned " +
      JSON.stringify(f.actual) +
      ", expected " +
      JSON.stringify(f.expectedOutput)
    );
  });

  return [
    "YOUR PREVIOUS CODE FAILED TEST CASES. Fix the logic and regenerate.",
    "",
    "DO NOT change the function signature or test cases. ONLY fix the code logic.",
    "DO NOT use markdown code fences. Output ONLY valid code.",
    "",
    "FAILED TESTS:",
    ...failureLines,
    "",
    "PREVIOUS CODE:",
    "```",
    previousCode,
    "```",
    "",
    "ORIGINAL PROBLEM: " + originalProblem,
    "",
    "REQUIREMENTS:",
    requirements,
    "",
    "FUNCTION SIGNATURE: " + functionSignature,
    testContext,
    "",
    `NOW REGENERATE THE COMPLETE, CORRECT ${language.toUpperCase()} CODE.`,
    "Keep ALL helper functions. Fix the algorithm logic only.",
  ].join("\n");
}

/* =========================================================
   TEST CONSISTENCY VALIDATION (lightweight, no AI call)
   Only validates structural consistency — not AI-based.
========================================================= */
export const validateTestsConsistency = createServerFn({ method: "POST" })
  .validator(
    z.object({
      problem: z.string(),
      requirements: z.array(z.string()),
      signature: z.string().optional(),
      tests: z.array(
        z.object({
          description: z.string().optional(),
          input: z.array(jsonSchema),
          expectedOutput: jsonSchema,
        }),
      ),
    }),
  )
  .handler(async ({ data }) => {
    const sig = detectProblemSignature(data.problem, data.requirements);
    const detectedSig = buildSigDescriptor(data.signature, undefined, sig);
    const oracle = getOracle(data.problem, data.requirements);
    const invalidIndexes: { index: number; reason: string }[] = [];
    const tests = data.tests.map((test, index) => {
      const truth = oracle?.(test.input);
      if (test.input.length !== detectedSig.paramCount) {
        invalidIndexes.push({
          index,
          reason: `input has ${test.input.length} argument(s) but function expects ${detectedSig.paramCount}`,
        });
      }
      return {
        ...test,
        expectedOutput: truth === undefined ? normalizeExpectedOutput(test.expectedOutput) : truth,
      };
    });

    return { valid: invalidIndexes.length === 0, invalidIndexes, tests };
  });

export const generateCode = createServerFn({ method: "POST" })
  .validator(
    z.object({
      problem: z.string(),
      requirements: z.array(z.string()),
      tests: z
        .array(
          z.object({
            description: z.string(),
            input: z.array(jsonSchema),
            expectedOutput: jsonSchema,
          }),
        )
        .optional(),
      signature: z.string().optional(),
      argNames: z.string().optional(),
      language: z.string().default("javascript").optional(),
      model: z.string().optional(),
      previousCode: z.string().max(30000).optional(),
      failures: z.array(z.object({
        description: z.string(),
        input: z.array(jsonSchema),
        expectedOutput: jsonSchema,
        actual: jsonSchema,
        error: z.string().optional(),
      })).max(50).optional(),
      validationErrors: z.array(z.string().max(1000)).max(20).optional(),
    }),
  )
  .handler(async ({ data }) => {
    const language = (data.language || "javascript").toLowerCase();
    const activeModel = resolveModel(data.model);
    const detectedSig = detectProblemSignature(data.problem, data.requirements);
    let functionSignature = data.signature || detectedSig.signature;

    // Normalise function signature for the target language
    if (language === "python") {
      let cleanSig = functionSignature
        .replace(/^function\s+/, "")
        .replace(/\s*\{.*/, "")
        .replace(/^def\s+/, "");
      cleanSig = cleanSig.replace(/:$/, "").trim();
      functionSignature = `def ${cleanSig}:`;
    }

    // Always enforce "solve" as the function name
    const funcNameMatch = functionSignature.match(
      /(?:def |public \w+ )?([a-zA-Z_$][0-9a-zA-Z_$]*)\s*\(/,
    );
    if (funcNameMatch && funcNameMatch[1] !== "solve") {
      const oldName = funcNameMatch[1];
      if (oldName) functionSignature = functionSignature.replace(oldName, "solve");
    }
    const funcName = "solve";

    const reqList = data.requirements
      .filter(Boolean)
      .map((r: string, i: number) => i + 1 + ". " + r)
      .join("\n");

    const systemPrompt = buildCodeGenSystemPrompt(functionSignature, funcName, language);
    const testContext = buildTestContext(data.tests || [], funcName, language);

    const initialUserPrompt = [
      `Problem: ${data.problem}`,
      "",
      "Requirements:",
      reqList,
      `Write complete ${language} code now.`,
      `Function signature: ${functionSignature}`,
      testContext,
    ].join("\n");
    const userPrompt = data.previousCode
      ? data.validationErrors?.length
        ? buildRetryPromptFromValidation(
            data.problem,
            reqList,
            testContext,
            functionSignature,
            data.previousCode,
            data.validationErrors,
            language,
          )
        : buildRetryPromptFromTestFailures(
            data.problem,
            reqList,
            testContext,
            functionSignature,
            data.previousCode,
            (data.failures ?? []).map(({ error, ...failure }) =>
              error === undefined ? failure : { ...failure, error },
            ),
            language,
          )
      : initialUserPrompt;

    const { content: raw, meta } = await callAIWithMeta(systemPrompt, userPrompt, false, {
      model: activeModel,
      temperature: 0.1,
    });
    const code = extractExecutableCode(raw, functionSignature, funcName, language);
    const validation = language === "python"
      ? await validatePython(code)
      : validateCode(code, funcName);
    return {
      code,
      attempts: 1,
      model: activeModel,
      language,
      codeGenerationSuccess: code.trim().length > 0,
      validationErrors: validation.errors,
      passedDuringGeneration: null,
      totalTestsDuringGeneration: data.tests?.length ?? 0,
      llmCalls: [{ step: "codeGeneration:attempt1", ...meta }],
      llmTimeMs: meta.latencyMs,
      executionTimeMs: 0,
    };
  });

export const generateSuggestions = createServerFn({ method: "POST" })
  .validator(
    z.object({
      problem: z.string().max(10000),
      requirements: z.array(z.string().max(2000)).max(50),
      code: z.string().max(30000),
      language: z.enum(["javascript", "python"]),
      model: z.string().optional(),
      currentRunId: z.string().max(100),
      failedTests: z.array(z.object({
        description: z.string().max(200),
        input: z.array(jsonSchema),
        expectedOutput: jsonSchema,
        actual: jsonSchema.optional(),
        error: z.string().max(200).optional(),
      })).max(5),
    }),
  )
  .handler(async ({ data }) => {
    const llmCalls: LlmCallRecord[] = [];
    try {
      const activeModel = resolveModel(data.model);
      const shortValue = (value: unknown, limit = 200) => {
        const serialized = typeof value === "string" ? value : JSON.stringify(value);
        return (serialized ?? "null").slice(0, limit);
      };
      const failedTests = data.failedTests.slice(0, 5);
      const failedTestLines = failedTests.map((test, index) =>
        `${index + 1}) ${test.description.slice(0, 200)} | input: ${shortValue(test.input)} | expected: ${shortValue(test.expectedOutput)} | actual: ${shortValue(test.actual)} | error: ${shortValue(test.error ?? "none")}`,
      ).join("\n");
      const userPrompt = [
        `PROBLEM: ${data.problem.slice(0, 1500)}`,
        "REQUIREMENTS:",
        ...data.requirements.slice(0, 50).map((requirement) => `- ${requirement.slice(0, 300)}`),
        `LANGUAGE: ${data.language}`,
        "CODE:",
        data.code.slice(0, 3000),
        "FAILED TESTS:",
        failedTestLines,
      ].join("\n");
      const systemPrompt = [
        "You are a senior code reviewer helping a student fix failing code.",
        "You are given a problem, its requirements, the code, and the test cases that failed.",
        'Respond ONLY with valid JSON: {"suggestions": ["...", "..."]}',
        "Rules:",
        "- Give 2 to 4 suggestions, each under 30 words.",
        "- Each suggestion must name the specific cause (e.g. off-by-one error, missing edge case for 0 or 1, wrong return type, wrong loop bound) AND the specific fix.",
        "- Refer to the failing test by its input and by expected vs actual output.",
        "- If the failure is a syntax or runtime error, explain that error first.",
        "- Do not rewrite the whole solution. Do not repeat the problem statement.",
        "- No markdown, no text outside the JSON.",
      ].join("\n");
      const { content, meta } = await callAIWithMeta(systemPrompt, userPrompt, true, {
        model: activeModel,
        temperature: 0.2,
        numPredict: 250,
        keepAlive: "10m",
      });
      llmCalls.push({ step: "suggestions", ...meta });
      let suggestions = parseSuggestions(content);
      if (suggestions.length === 0) {
        const retry = await callAIWithMeta(
          "Give up to 4 short code-fix suggestions as a plain bulleted list. No JSON or other text.",
          `Problem: ${data.problem.slice(0, 1500)}\nCode:\n${data.code.slice(0, 3000)}\nFailed tests:\n${failedTestLines}`,
          false,
          { model: activeModel, temperature: 0.2, numPredict: 250, keepAlive: "10m" },
        );
        llmCalls.push({ step: "suggestions:retry", ...retry.meta });
        suggestions = parseSuggestions(retry.content);
      }
      return {
        suggestions,
        currentRunId: data.currentRunId,
        ...(suggestions.length ? {} : { error: "Suggestions unavailable." }),
        llmCalls,
      };
    } catch {
      return {
        suggestions: [],
        currentRunId: data.currentRunId,
        error: "Suggestions unavailable.",
        llmCalls,
      };
    }
  });

/* =========================================================
   MODEL SWITCHING (Runtime config without server restart)
========================================================= */

export const setActiveModel = createServerFn({ method: "POST" })
  .validator(z.object({ model: z.string() }))
  .handler(async ({ data }) => {
    const model = normalizeModel(data.model);
    const supported = getSupportedModels();
    if (!model) {
      return {
        success: false,
        model: getCurrentModel(),
        error: `Unsupported model: "${data.model}". Supported: ${supported.join(", ")}`,
      };
    }
    return { success: true, model };
  });

export const getActiveModel = createServerFn({ method: "GET" }).handler(async () => {
  return {
    model: getCurrentModel(),
    supported: getSupportedModels(),
  };
});
