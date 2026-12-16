export class FoundryError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = 'FoundryError';
    this.code = code;
  }
}

export function isFoundryError(error: unknown): error is FoundryError {
  return error instanceof FoundryError;
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'unknown error';
}
