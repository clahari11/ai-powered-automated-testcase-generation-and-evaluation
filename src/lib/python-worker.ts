import type { Json, TestCase, TestResult } from "./spec2code-store";

type RunRequest = { code: string; tests: TestCase[] };

type PyodideLoader = typeof import("pyodide")["loadPyodide"];
let pyodidePromise: ReturnType<PyodideLoader> | null = null;

function blockNetworkAccess() {
  const deny = () => {
    throw new Error("Network access is disabled while running code.");
  };
  Object.defineProperty(self, "fetch", { value: deny, configurable: false, writable: false });
  for (const name of ["XMLHttpRequest", "WebSocket", "EventSource", "WebTransport", "Worker", "SharedWorker", "BroadcastChannel", "importScripts"]) {
    Object.defineProperty(self, name, { value: undefined, configurable: false, writable: false });
  }
}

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

self.onmessage = async (event: MessageEvent<RunRequest>) => {
  const { code, tests } = event.data;
  try {
    pyodidePromise ??= import(/* @vite-ignore */ new URL("/pyodide/pyodide.mjs", self.location.origin).href)
      .then((module) => (module as { loadPyodide: PyodideLoader }).loadPyodide({ indexURL: "/pyodide/" }));
    const pyodide = await pyodidePromise;
    pyodide.globals["set"]("__s2c_code", code);
    pyodide.globals["set"]("__s2c_tests", JSON.stringify(tests));
    blockNetworkAccess();
    const resultJson = await pyodide.runPythonAsync(`
import json, time, traceback
namespace = {}
exec(compile(__s2c_code, "<solution>", "exec"), namespace)
solve = namespace.get("solve")
if not callable(solve):
    raise ValueError('No function named "solve" was defined.')
output = []
for test in json.loads(__s2c_tests):
    started = time.time() * 1000
    try:
        actual = solve(*test["input"])
        json.dumps(actual)
        output.append({"description": test["description"], "input": test["input"], "expectedOutput": test["expectedOutput"], "passed": actual == test["expectedOutput"], "actual": actual, "time": round(time.time() * 1000 - started, 2)})
    except Exception as error:
        output.append({"description": test["description"], "input": test["input"], "expectedOutput": test["expectedOutput"], "passed": isinstance(test["expectedOutput"], str) and test["expectedOutput"].lower() == "error", "actual": None, "error": str(error), "time": round(time.time() * 1000 - started, 2)})
json.dumps(output)
`);
    const parsed = JSON.parse(String(resultJson)) as (TestResult | undefined)[];
    const results = tests.map((test, index) => {
      const result = parsed[index];
      if (!result) return { ...test, passed: false, actual: null, error: "No Python result was returned." };
      return {
        ...test,
        ...result,
        actual: result.actual ?? null,
        passed: result.passed && equal(result.actual ?? null, test.expectedOutput),
      };
    });
    self.postMessage(results);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Python execution failed.";
    self.postMessage(tests.map((test) => ({ ...test, passed: false, actual: null, error: message })));
  }
};