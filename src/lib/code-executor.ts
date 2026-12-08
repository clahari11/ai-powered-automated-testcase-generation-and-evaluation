import { runPythonTestsInWorker } from "./server-executor";
import type { Json, TestCase, TestResult } from "./spec2code-store";

const EXECUTION_TIMEOUT_MS = 5000;

function equal(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => {
      const other = b[index];
      return other !== undefined && equal(value, other);
    });
  }
  const keysA = Object.keys(a).sort();
  const keysB = Object.keys(b).sort();
  return keysA.join("\0") === keysB.join("\0") && keysA.every((key) => {
    const left = (a as Record<string, Json>)[key];
    const right = (b as Record<string, Json>)[key];
    return left !== undefined && right !== undefined && equal(left, right);
  });
}

function runJavaScript(code: string, test: TestCase): Promise<TestResult> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./javascript-worker.ts", import.meta.url), { type: "module" });
    let timer = 0;
    const finish = (result: TestResult) => {
      window.clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    timer = window.setTimeout(() => {
      finish({ ...test, passed: false, actual: null, error: `Execution timed out after ${EXECUTION_TIMEOUT_MS / 1000}s` });
    }, EXECUTION_TIMEOUT_MS);
    worker.onmessage = (event: MessageEvent<{ actual?: Json; error?: string }>) => {
      if (event.data.error) {
        const expectedError = typeof test.expectedOutput === "string" && test.expectedOutput.toLowerCase() === "error";
        finish({ ...test, passed: expectedError, actual: null, error: event.data.error });
      } else {
        const actual = event.data.actual ?? null;
        finish({ ...test, actual, passed: equal(actual, test.expectedOutput) });
      }
    };
    worker.onerror = () => finish({ ...test, passed: false, actual: null, error: "Code execution failed." });
    worker.postMessage({ code, input: test.input });
  });
}

export async function runAllTests(code: string, tests: TestCase[], language: "javascript" | "python"): Promise<TestResult[]> {
  if (language === "python") return runPythonTestsInWorker(code, tests);
  const results: TestResult[] = [];
  for (const test of tests) results.push(await runJavaScript(code, test));
  return results;
}