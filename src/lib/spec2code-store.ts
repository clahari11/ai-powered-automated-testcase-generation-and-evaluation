import { create } from "zustand";

export type Json = string | number | boolean | null | Json[] | { [k: string]: Json };

export type Language = "javascript" | "python";

export type TestCase = {
  description: string;
  input: Json[];
  expectedOutput: Json;
};

export type TestResult = TestCase & {
  passed: boolean;
  actual: Json;
  error?: string;
  stdout?: string;
  stderr?: string;
  compileOutput?: string;
  time?: number;
};

export type LlmCallRecord = {
  step: string;
  model: string;
  latencyMs: number;
  promptEvalCount?: number;
  evalCount?: number;
  promptTokens?: number;
  generatedTokens?: number;
};

type State = {
  problem: string;
  title: string;
  requirements: string[];
  signature: string;
  argNames: string;
  tests: TestCase[];
  generatedCode: string;
  manualCode: string;
  aiLanguage: Language;
  manualLanguage: Language;
  results: TestResult[];
  suggestions: string[];
  suggestionsLoading: boolean;
  suggestionsUnavailable: boolean;
  llmCalls: LlmCallRecord[];
  currentRunId: string | null;
  codeAttempts: number;
  /** The LLM model name used for the most recent code generation */
  llmModel: string;
  generatedCodeModel: string | null;
  hasPredeterminedSignature: boolean;
  runModel: string;
  runLanguage: Language | "manual";
  setProblem: (p: string) => void;
  setRefined: (title: string, reqs: string[], signature?: string, argNames?: string) => void;
  setRequirements: (reqs: string[]) => void;
  setSignature: (s: string) => void;
  setArgNames: (a: string) => void;
  setTests: (t: TestCase[]) => void;
  setGeneratedCode: (c: string) => void;
  setManualCode: (c: string) => void;
  setAiLanguage: (lang: Language) => void;
  setManualLanguage: (lang: Language) => void;
  setResults: (r: TestResult[]) => void;
  setSuggestions: (s: string[]) => void;
  setSuggestionsLoading: (loading: boolean) => void;
  setSuggestionsUnavailable: (unavailable: boolean) => void;
  addLlmCalls: (calls: LlmCallRecord[]) => void;
  setCurrentRunId: (id: string | null) => void;
  appendLlmCalls: (calls: LlmCallRecord[]) => void;
  setCodeAttempts: (n: number) => void;
  setLlmModel: (model: string) => void;
  setGeneratedCodeModel: (model: string | null) => void;
  setCurrentRunMetadata: (model: string, language: Language | "manual") => void;
  reset: () => void;
};

export const DEFAULT_SOLVE_CODE_JS = `function solve(input) {\n    // Your code here\n}\n`;

/**
 * Returns a default code template for the given language and signature.
 * Uses the actual signature (e.g. "solve(a, b)") rather than a hardcoded placeholder.
 */
export function getDefaultCode(language: Language, signature: string = "solve(input)"): string {
  // Extract just the parameter portion from the signature, e.g. "solve(a, b)" → "a, b"
  const paramMatch = signature.match(/solve\s*\(([^)]*)\)/);
  const params = paramMatch ? paramMatch[1] : "input";

  if (language === "python") {
    return `def solve(${params}):\n    # Your code here\n    pass\n`;
  } else {
    return `function solve(${params}) {\n    // Your code here\n}\n`;
  }
}

/* -------- persistence of the user's model / language choice -------- */
const MODEL_KEY = "spec2code.model";
const LANG_KEY = "spec2code.language";

function readStored(key: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key: string, value: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore */
  }
}

export const SUPPORTED_MODELS = [
  { value: "mistral:latest", label: "Mistral" },
  { value: "qwen2.5-coder:latest", label: "Qwen 2.5 Coder" },
] as const;

export function loadStoredModel(): string {
  const stored = readStored(MODEL_KEY, "mistral:latest");
  return SUPPORTED_MODELS.some((m) => m.value === stored) ? stored : "mistral:latest";
}

export function loadStoredLanguage(): Language {
  const stored = readStored(LANG_KEY, "javascript");
  return stored === "python" ? "python" : "javascript";
}

export const useSpec2Code = create<State>((set) => ({
  problem: "",
  title: "",
  requirements: [],
  signature: "solve(arr)",
  argNames: "arr",
  tests: [],
  generatedCode: "",
  manualCode: DEFAULT_SOLVE_CODE_JS,
  codeAttempts: 0,
  aiLanguage: "javascript",
  manualLanguage: "javascript",
  results: [],
  suggestions: [],
  suggestionsLoading: false,
  suggestionsUnavailable: false,
  llmCalls: [],
  currentRunId: null,
  llmModel: "mistral:latest",
  generatedCodeModel: null,
  hasPredeterminedSignature: false,
  runModel: "Manual",
  runLanguage: "manual",
  setProblem: (problem) => set({ problem }),
  setRefined: (title, requirements, signature, argNames) =>
    set((state) => {
      const sig = signature ?? state.signature;
      const manualCode =
        state.manualCode === DEFAULT_SOLVE_CODE_JS ||
        state.manualCode === getDefaultCode(state.manualLanguage, state.signature)
          ? getDefaultCode(state.manualLanguage, sig)
          : state.manualCode;
      return {
        title,
        requirements,
        signature: sig,
        argNames: argNames ?? state.argNames,
        manualCode,
        hasPredeterminedSignature: true,
      };
    }),
  setRequirements: (requirements) => set({ requirements }),
  setSignature: (signature) => set({ signature }),
  setArgNames: (argNames) => set({ argNames }),
  setTests: (tests) => set({ tests }),
  setGeneratedCode: (generatedCode) => set({ generatedCode }),
  setManualCode: (manualCode) => set({ manualCode }),
  setAiLanguage: (aiLanguage) => {
    writeStored(LANG_KEY, aiLanguage);
    set((state) => ({
      aiLanguage,
      generatedCode: getDefaultCode(aiLanguage, state.signature),
      generatedCodeModel: null,
    }));
  },
  setManualLanguage: (manualLanguage) =>
    set((state) => ({
      manualLanguage,
      manualCode: getDefaultCode(manualLanguage, state.signature),
    })),
  setResults: (results) => set({ results }),
  setSuggestions: (suggestions) => set({ suggestions }),
  setSuggestionsLoading: (suggestionsLoading) => set({ suggestionsLoading }),
  setSuggestionsUnavailable: (suggestionsUnavailable) => set({ suggestionsUnavailable }),
  addLlmCalls: (calls) => set((state) => ({ llmCalls: [...state.llmCalls, ...calls] })),
  setCurrentRunId: (currentRunId) => set({ currentRunId }),
  appendLlmCalls: (calls) => set((state) => ({ llmCalls: [...state.llmCalls, ...calls] })),
  setCodeAttempts: (codeAttempts) => set({ codeAttempts }),
  setLlmModel: (llmModel) => {
    writeStored(MODEL_KEY, llmModel);
    set({ llmModel });
  },
  setGeneratedCodeModel: (generatedCodeModel) => set({ generatedCodeModel }),
  setCurrentRunMetadata: (runModel, runLanguage) => set({ runModel, runLanguage }),
  // Reset clears the workflow but PRESERVES the selected model and language.
  reset: () =>
    set((state) => ({
      problem: "",
      title: "",
      requirements: [],
      signature: "solve(arr)",
      argNames: "arr",
      tests: [],
      generatedCode: "",
      manualCode: getDefaultCode(state.manualLanguage, "solve(arr)"),
      results: [],
      suggestions: [],
      suggestionsLoading: false,
      suggestionsUnavailable: false,
      llmCalls: [],
      currentRunId: null,
      codeAttempts: 0,
      generatedCodeModel: null,
      hasPredeterminedSignature: false,
      runModel: "Manual",
      runLanguage: "manual",
    })),
}));
