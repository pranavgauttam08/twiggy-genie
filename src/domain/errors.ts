export class DomainError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
    public details?: Record<string, unknown>,
  ) {
    super(message);
  }
}
export const notFound = (what: string) => new DomainError("NOT_FOUND", `${what} not found`, 404);
