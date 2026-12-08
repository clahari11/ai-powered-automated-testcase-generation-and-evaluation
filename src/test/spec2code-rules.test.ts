import { describe, expect, it } from "vitest";

import { getDefaultCode, loadStoredModel } from "@/lib/spec2code-store";
import { normalizeModel } from "@/lib/llm-client.server";
import { generateWithRetries, normalizeExpectedOutput } from "@/lib/code-generation";
import { buildLocalSuggestions, isCurrentRunId, parseSuggestions } from "@/lib/suggestions";
import { extractExecutableCode } from "@/lib/spec2code.functions";
import type { TestCase, TestResult } from "@/lib/spec2code-store";
import {
  addRun,
  clearRuns,
  createProblemKey,
  getComparableModelRuns,
  getRunPassRate,
  groupRunsByProblem,
  getRuns,
  type RunRecord,
} from "@/lib/run-history";

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: crypto.randomUUID(),
    timestamp: "2026-11-09T00:00:00.000Z",
    problemTitle: "Add two numbers",
    problemKey: createProblemKey("  Add   Two Numbers\n", true),
    model: "mistral:latest",
    language: "javascript",
    passed: 1,
    total: 5,
    passRate: 20,
    codeAttempts: 1,
    totalLlmMs: 250,
    promptTokens: 20,
    generatedTokens: 8,
    ...overrides,
  };
}

describe("Spec2Code migration rules", () => {
  it("defaults to the supported Mistral model when no stored preference exists", () => {
    expect(loadStoredModel()).toBe("mistral:latest");
  });

  it("keeps the imported model choices and rejects silent substitution", () => {
    expect(normalizeModel("mistral:latest")).toBe("mistral:latest");
    expect(normalizeModel("qwen2.5-coder:latest")).toBe("qwen2.5-coder:latest");
    expect(normalizeModel("unsupported-model")).toBeNull();
  });

  it("creates language-specific solve templates from the approved signature", () => {
    expect(getDefaultCode("javascript", "solve(a, b)")).toContain("function solve(a, b)");
    expect(getDefaultCode("python", "solve(a, b)")).toContain("def solve(a, b):");
  });

  it("stores a completed comparison run once and clears it", () => {
    clearRuns();
    const run = {
      id: "comparison-test-run",
      timestamp: "2026-11-09T00:00:00.000Z",
      problemTitle: "Add two numbers",
      problemKey: createProblemKey("Add two numbers", true),
      model: "mistral:latest",
      language: "javascript",
      passed: 2,
      total: 2,
      passRate: 100,
      codeAttempts: 1,
      totalLlmMs: 250,
      promptTokens: 20,
      generatedTokens: 8,
    };
    addRun(run);
    addRun(run);
    expect(getRuns().filter((saved) => saved.id === run.id)).toHaveLength(1);
    clearRuns();
    expect(getRuns()).toHaveLength(0);
  });

  it("groups AI title variations by the normalized original problem key", () => {
    const key = createProblemKey("  Add   Two Numbers \n", true);
    const runs = groupRunsByProblem([
      makeRun({ id: "mistral-title", problemTitle: "Add Two Numbers", problemKey: key }),
      makeRun({
        id: "qwen-title",
        problemTitle: "Add Two Numbers (Pre-Determined Signature)",
        problemKey: key,
      }),
    ]);

    expect(runs.size).toBe(1);
    expect(runs.get(key)?.map((run) => run.id)).toEqual(["mistral-title", "qwen-title"]);
    expect(createProblemKey("Add Two Numbers", false)).not.toBe(key);
  });

  it("falls back to the title for older runs without a problem key", () => {
    const oldRun = makeRun({ problemTitle: "Old problem title" });
    delete oldRun.problemKey;
    const groups = groupRunsByProblem([oldRun]);

    expect(groups.get("legacy:old problem title")).toHaveLength(1);
  });

  it("shows a 1/5 run as a 20 percent pass rate", () => {
    expect(getRunPassRate(makeRun({ passed: 1, total: 5, passRate: 0 }))).toBe(20);
  });

  it("keeps Mistral and Qwen runs together for the same problem", () => {
    const key = createProblemKey("Add two numbers", true);
    const groups = groupRunsByProblem([
      makeRun({ id: "mistral-run", model: "mistral:latest", problemKey: key }),
      makeRun({ id: "qwen-run", model: "qwen2.5-coder:latest", problemKey: key }),
    ]);
    const problemRuns = groups.get(key) ?? [];

    expect(problemRuns.map((run) => run.model)).toEqual(["mistral:latest", "qwen2.5-coder:latest"]);
  });

  it("excludes manual runs from model comparisons", () => {
    const compared = getComparableModelRuns([
      makeRun({ model: "mistral:latest" }),
      makeRun({ model: "qwen2.5-coder:latest" }),
      makeRun({ model: "Manual", language: "manual" }),
    ]);

    expect(compared.map((run) => run.model)).toEqual(["mistral:latest", "qwen2.5-coder:latest"]);
  });
});

describe("code-generation reliability", () => {
  it("normalizes generated error expectations to the runner sentinel", () => {
    expect(normalizeExpectedOutput("Error: invalid input")).toBe("Error");
    expect(normalizeExpectedOutput(5)).toBe(5);
  });

  it("extracts code from markdown fences", () => {
    expect(extractExecutableCode("```javascript\nfunction solve(n) { return n; }\n```", "solve(n)", "solve"))
      .toContain("function solve(n)");
  });

  it("strips prose around executable code", () => {
    const extracted = extractExecutableCode(
      "Here is the code:\nfunction solve(n) { return n; }\nThis function returns its input.",
      "solve(n)",
      "solve",
    );
    expect(extracted).toBe("function solve(n) { return n; }");
  });

  it("renames the only top-level function to solve", () => {
    expect(extractExecutableCode("function add(a, b) { return a + b; }", "solve(a, b)", "solve"))
      .toContain("function solve(a, b)");
  });

  it("stops after the first successful test run", async () => {
    const tests: TestCase[] = [{ description: "one", input: [], expectedOutput: 1 }];
    let calls = 0;
    const result = await generateWithRetries(
      async () => ({ code: `attempt-${++calls}`, validationErrors: [] }),
      async (code) => [{ ...tests[0]!, passed: code === "attempt-1", actual: 1 } as TestResult],
      tests,
    );
    expect(result.attempts).toHaveLength(1);
    expect(result.results[0]?.passed).toBe(true);
  });

  it("stops after three failed attempts and keeps the best result", async () => {
    const tests: TestCase[] = [
      { description: "one", input: [], expectedOutput: 1 },
      { description: "two", input: [], expectedOutput: 2 },
    ];
    const passCounts: Record<string, number> = { first: 1, second: 0, third: 1 };
    let calls = 0;
    const result = await generateWithRetries(
      async (feedback) => {
        calls++;
        if (feedback) expect(feedback.previousCode).toBe("first");
        return { code: ["first", "second", "third"][calls - 1]!, validationErrors: ["incomplete"] };
      },
      async (code) => tests.map((test, index) => ({
        ...test,
        passed: index < (passCounts[code] ?? 0),
        actual: index,
      })),
      tests,
    );
    expect(result.attempts).toHaveLength(3);
    expect(result.best?.code).toBe("first");
    expect(result.results.filter((test) => test.passed)).toHaveLength(1);
  });
});

describe("suggestion reliability", () => {
  it("parses string suggestions and suggestion objects", () => {
    expect(parseSuggestions('{"suggestions":["Fix the loop",{"cause":"off by one","fix":"use n - 1"}]}'))
      .toEqual(["Fix the loop", "off by one. use n - 1"]);
  });

  it("parses bulleted text and uses fallback for garbage", () => {
    expect(parseSuggestions("- Handle empty input\n2. Return the computed value"))
      .toEqual(["Handle empty input", "Return the computed value"]);
    expect(parseSuggestions("not structured output", ["Check the failing case"]))
      .toEqual(["Check the failing case"]);
  });

  it("creates local failure guidance and rejects stale run ids", () => {
    const failures: TestResult[] = [{
      description: "empty array",
      input: [[]],
      expectedOutput: 0,
      actual: null,
      passed: false,
      error: "TypeError: missing value",
    }];
    expect(buildLocalSuggestions(failures)[0]).toContain("empty array");
    expect(isCurrentRunId("new-run", "old-run")).toBe(false);
    expect(isCurrentRunId("new-run", "new-run")).toBe(true);
  });
});
