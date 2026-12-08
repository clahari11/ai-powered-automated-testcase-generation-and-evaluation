import type { Json, TestCase, TestResult } from "./spec2code-store";

export async function runPythonTestsInWorker(
  code: string,
  tests: TestCase[],
  timeoutMs = 60000,
): Promise<TestResult[]> {
  if (typeof Worker === "undefined") {
    return tests.map((test) => ({ ...test, passed: false, actual: null, error: "Python execution is not available in this browser." }));
  }

  const worker = new Worker(new URL("./python-worker.ts", import.meta.url), { type: "module" });
  return new Promise((resolve) => {
    let settled = false;
    const timeout = window.setTimeout(() => {
      finish(tests.map((test) => ({ ...test, passed: false, actual: null, error: "Python execution timed out." })));
    }, timeoutMs);

    const finish = (results: TestResult[]) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timeout);
      worker.terminate();
      resolve(results);
    };

    worker.onmessage = (event: MessageEvent<TestResult[]>) => finish(event.data);
    worker.onerror = () => finish(tests.map((test) => ({ ...test, passed: false, actual: null, error: "Python execution failed in the browser runtime." })));
    worker.postMessage({ code, tests });
  });
}

export async function runPythonTests(code: string, tests: TestCase[]): Promise<TestResult[]> {
  return runPythonTestsInWorker(code, tests);
}

export type { Json };