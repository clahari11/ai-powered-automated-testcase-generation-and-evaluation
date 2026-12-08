export type ValidationResult = { valid: boolean; errors: string[] };

export async function validatePython(code: string, functionName = "solve"): Promise<ValidationResult> {
  if (!code.trim()) return { valid: false, errors: ["No code was generated."] };
  if (!new RegExp(`^def\\s+${functionName}\\s*\\(`, "m").test(code)) {
    return { valid: false, errors: [`Define the function ${functionName}(...) at the top level.`] };
  }
  if (/^\s*#\s*(TODO|FIXME|HACK|your code here|placeholder)\b|^\s*pass\s*$/im.test(code)) {
    return { valid: false, errors: ["The Python function still contains a placeholder."] };
  }
  return { valid: true, errors: [] };
}