export type RunRecord = {
  id: string;
  timestamp: string;
  problemTitle: string;
  problemKey?: string;
  model: string;
  language: string;
  passed: number;
  total: number;
  passRate: number;
  codeAttempts: number;
  totalLlmMs: number;
  promptTokens: number;
  generatedTokens: number;
};

const HISTORY_KEY = "spec2code.run-history";
export const COMPARISON_MODELS = ["mistral:latest", "qwen2.5-coder:latest"] as const;

export function normalizeProblemText(problem: string): string {
  return problem.trim().toLowerCase().replace(/\s+/g, " ");
}

export function createProblemKey(problem: string, hasPredeterminedSignature: boolean): string {
  const signatureMode = hasPredeterminedSignature ? "predetermined" : "not-predetermined";
  return `${signatureMode}:${normalizeProblemText(problem)}`;
}

export function getRunProblemKey(run: RunRecord): string {
  return run.problemKey ?? `legacy:${normalizeProblemText(run.problemTitle)}`;
}

export function groupRunsByProblem(runs: RunRecord[]): Map<string, RunRecord[]> {
  const grouped = new Map<string, RunRecord[]>();
  for (const run of runs) {
    const key = getRunProblemKey(run);
    grouped.set(key, [...(grouped.get(key) ?? []), run]);
  }
  return grouped;
}

export function getComparableModelRuns(runs: RunRecord[]): RunRecord[] {
  return runs.filter(
    (run) =>
      COMPARISON_MODELS.includes(run.model as (typeof COMPARISON_MODELS)[number]) &&
      Number.isInteger(run.passed) &&
      Number.isInteger(run.total) &&
      Number.isInteger(run.codeAttempts) &&
      run.total > 0 &&
      run.passed >= 0 &&
      run.passed <= run.total &&
      run.codeAttempts > 0 &&
      run.totalLlmMs >= 0 &&
      run.promptTokens >= 0 &&
      run.generatedTokens >= 0 &&
      Number.isFinite(run.passRate) &&
      Number.isFinite(run.totalLlmMs),
  );
}

export function getRunPassRate(run: RunRecord): number {
  return run.total > 0 ? Math.round((run.passed / run.total) * 100) : 0;
}

export function getRuns(): RunRecord[] {
  if (typeof window === "undefined") return [];
  try {
    const stored = window.localStorage.getItem(HISTORY_KEY);
    if (!stored) return [];
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter(isRunRecord) : [];
  } catch {
    return [];
  }
}

export function addRun(run: RunRecord): RunRecord[] {
  const runs = getRuns();
  if (run.total <= 0 || run.codeAttempts <= 0) return runs;
  if (runs.some((item) => item.id === run.id)) return runs;
  const next = [run, ...runs];
  writeRuns(next);
  return next;
}

export function clearRuns(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(HISTORY_KEY);
  } catch {
    // Storage can be unavailable in private or restricted browsing modes.
  }
}

function writeRuns(runs: RunRecord[]): void {
  try {
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(runs));
  } catch {
    // Keep the workflow usable if the browser blocks local storage.
  }
}

function isRunRecord(value: unknown): value is RunRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as Partial<RunRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.timestamp === "string" &&
    typeof record.problemTitle === "string" &&
    typeof record.model === "string" &&
    (record.problemKey === undefined || typeof record.problemKey === "string") &&
    typeof record.language === "string" &&
    typeof record.passed === "number" &&
    typeof record.total === "number" &&
    typeof record.passRate === "number" &&
    typeof record.codeAttempts === "number" &&
    typeof record.totalLlmMs === "number" &&
    typeof record.promptTokens === "number" &&
    typeof record.generatedTokens === "number"
  );
}
