/** An error meant for the user: its message is shown as is, with the given HTTP status. */
export class HttpError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

/** Let an async route handler throw instead of having to catch. */
export function asyncRoute(handler) {
    return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

export const badRequest = (message, extra) => new HttpError(400, message, extra);
export const notFound = (message) => new HttpError(404, message);
