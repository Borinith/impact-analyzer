export type StackHints = {
  label: string;
  notes: string[];
};

export const ANGULAR_HINTS: StackHints = {
  label: 'Angular (TypeScript)',
  notes: [
    'TypeScript interfaces are compile-time only; they do not strip fields at runtime.',
    'Object spread ({ ...item }) forwards every field, including undeclared ones.',
    'Template bindings (ngModel, formControlName, matColumnDef, mat-sort-header) are consumers even though they are not TypeScript.',
    'A string literal used as a producer column name fails at runtime, not at compile time.'
  ]
};

/**
 * Infers consumer stack semantics from the repository file list.
 *
 * Detection is grounded in files that actually exist rather than in config or
 * assumption, so the same analyzer serves repositories of different stacks.
 * Rules are added only for stacks whose semantics have been verified against
 * real code; an unknown stack yields no hints and the prompt stays generic.
 *
 * @param files - Repository-relative paths from the indexed snapshot.
 * @returns Hints for the detected stack, or undefined when nothing is recognized.
 */
export function detectStackHints(files: string[]): StackHints | undefined {
  if (files.some((f) => f.endsWith('angular.json'))) {
    return ANGULAR_HINTS;
  }
  else {
    return undefined;
  }
}
