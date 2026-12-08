import type { TestResult } from "./spec2code-store";

const SUGGESTION_FIELDS = ["cause", "fix", "suggestion", "text", "description"] as const;

function sentence(value: string) {
  return value.trim().replace(/^[\s-*\d.)]+/, "").replace(/\s+/g, " ").slice(0, 300);
}

function normalize(values: unknown[], fallback: string[]) {
  const output: string[] = [];
  const seen = new Set<string>();
  const append = (candidates: unknown[]) => {
    for (const value of candidates) {
      if (typeof value !== "string") continue;
      const text = sentence(value);
      const key = text.toLowerCase();
      if (!text || seen.has(key)) continue;
      seen.add(key);
      output.push(text);
      if (output.length === 4) break;
    }
  };
  append(values);
  if (output.length === 0) append(fallback);
  return output;
}

function fromValue(value: unknown): unknown[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(fromValue);
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  const fields = SUGGESTION_FIELDS.flatMap((field) => {
    const part = record[field];
    return typeof part === "string" && part.trim() ? [part.trim()] : [];
  });
  return fields.length ? [fields.join(". ")] : [];
}

export function parseSuggestions(raw: string, fallback: string[] = []): string[] {
  const cleaned = raw.trim().replace(/^```(?:json|text)?\s*/i, "").replace(/\s*```$/, "").trim();
  try {
    const parsed: unknown = JSON.parse(cleaned);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const suggestions = (parsed as Record<string, unknown>).suggestions;
      return normalize(fromValue(suggestions), fallback);
    }
    return normalize(fromValue(parsed), fallback);
  } catch {
    const bullets = cleaned
      .split(/\r?\n/)
      .map((line) => line.match(/^\s*(?:[-*+]\s+|\d+[.)]\s+)(.+)$/)?.[1])
      .filter((line): line is string => Boolean(line));
    return normalize(bullets, fallback);
  }
}

function shortValue(value: unknown) {
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? String(value);
  } catch {
    serialized = String(value);
  }
  return serialized.slice(0, 200);
}

export function buildLocalSuggestions(failures: TestResult[]): string[] {
  const output: string[] = [];
  for (const failure of failures.filter((result) => !result.passed).slice(0, 4)) {
    if (failure.error) {
      output.push(`Test '${failure.description}' threw: ${failure.error.slice(0, 150)} - handle this case`);
      continue;
    }
    if (typeof failure.expectedOutput === "number" && typeof failure.actual === "string") {
      output.push("Returned a string instead of a number - return the value, don't print it");
      continue;
    }
    const args = failure.input.map(shortValue).join(", ").slice(0, 120);
    output.push(
      `solve(${args}) returned ${shortValue(failure.actual)}, expected ${shortValue(failure.expectedOutput)} - check the operator or logic`,
    );
  }
  return normalize(output, ["Review the failing test inputs and return the expected value for each case."]);
}

export function isCurrentRunId(currentRunId: string | null, responseRunId: string) {
  return currentRunId === responseRunId;
}

