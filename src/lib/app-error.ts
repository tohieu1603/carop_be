export class AppError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(status: number, code: string, message?: string, details?: unknown) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.details = details;
    this.name = 'AppError';
  }

  static badRequest(code = 'invalid_input', message?: string, details?: unknown) {
    return new AppError(400, code, message, details);
  }
  static unauthorized(code = 'unauthorized', message?: string) {
    return new AppError(401, code, message);
  }
  static forbidden(code = 'forbidden', message?: string) {
    return new AppError(403, code, message);
  }
  static notFound(code = 'not_found', message?: string) {
    return new AppError(404, code, message);
  }
  static conflict(code = 'conflict', message?: string, details?: unknown) {
    return new AppError(409, code, message, details);
  }
  static gone(code = 'gone', message?: string) {
    return new AppError(410, code, message);
  }
  static unprocessable(code = 'unprocessable', message?: string, details?: unknown) {
    return new AppError(422, code, message, details);
  }
  static locked(code = 'locked', message?: string) {
    return new AppError(423, code, message);
  }
  static tooManyRequests(code = 'too_many_requests', message?: string) {
    return new AppError(429, code, message);
  }
  static internal(code = 'internal_error', message?: string) {
    return new AppError(500, code, message);
  }
}
