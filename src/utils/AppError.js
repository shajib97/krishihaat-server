// An error with an HTTP status that is safe to show to the client.
export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "AppError";
    this.status = status;
  }
}

export const badRequest = (message) => new AppError(400, message);
export const notFound = (message = "Not found") => new AppError(404, message);
export const conflict = (message) => new AppError(409, message);
export const forbidden = (message = "You do not have access to this resource") => new AppError(403, message);
