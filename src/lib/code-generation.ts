import type { Json, TestCase, TestResult } from "./spec2code-store";

export const MAX_CODE_RETRIES = 3;

export type RetryFailure = Pick<TestResult, "description" | "input" | "expectedOutput" | "actual"> & {
  error?: string;
};

export type RetryFeedback = {
  previousCode: string;
  failures: RetryFailure[];
  validationErrors: string[];
};

export type CodeAttempt = {
  code: string;
  validationErrors: string[];
};

export function normalizeExpectedOutput(value: Json): Json {
  return typeof value === "string" && /^error\s*:/i.test(value.trim()) ? "Error" : value;
}

export async function generateWithRetries<T extends CodeAttempt>(
  generate: (feedback?: RetryFeedback) => Promise<T>,
  runTests: (code: string, tests: TestCase[]) => Promise<TestResult[]>,
  tests: TestCase[],
  maxAttempts = MAX_CODE_RETRIES,
) {
  const attempts: T[] = [];
  let best: T | null = null;
  let bestResults: TestResult[] = [];
  let bestPassed = -1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const feedback = attempt === 0 || !best
      ? undefined
      : {
          previousCode: best.code,
          failures: bestResults.filter((result) => !result.passed).map((result) => ({
            description: result.description,
            input: result.input as Json[],
            expectedOutput: result.expectedOutput,
            actual: result.actual,
            ...(result.error ? { error: result.error } : {}),
          })),
          validationErrors: best.validationErrors,
        };
    let response: T;
    try {
      response = await generate(feedback);
    } catch (error) {
  if (attempts.length === 0) throw error;
  break;
}
    attempts.push(response);
    const results = await runTests(response.code, tests);
    const passed = results.filter((result) => result.passed).length;

    if (passed > bestPassed) {
      best = response;
      bestResults = results;
      bestPassed = passed;
    }

    if (tests.length > 0 && passed === tests.length) break;
    if (attempt + 1 === maxAttempts) break;
    if (response.validationErrors.length === 0 && results.every((result) => result.passed)) break;
  }

  return { best, results: bestResults, attempts };
}