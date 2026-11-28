// Shared HTTP helpers: one error shape for the whole API.
//   { "error": { "code": "...", "message": "...", "field": "..." } }

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const bad = (message, field) => new ApiError(400, "invalid_input", message, field ? { field } : {});
export const notFound = (what = "record") => new ApiError(404, "not_found", `${what} not found`);

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function errorResponse(err) {
  if (err instanceof ApiError) {
    return json({ error: { code: err.code, message: err.message, ...err.extra } }, err.status);
  }
  console.log("[error]", err && err.stack ? err.stack : String(err));
  return json({ error: { code: "server_error", message: "Something went wrong. Please try again." } }, 500);
}

/** Required trimmed string with a max length. */
export function text(value, field, label, max = 500) {
  if (typeof value !== "string" || !value.trim()) throw bad(`${label} is required`, field);
  const v = value.trim();
  if (v.length > max) throw bad(`${label} must be ${max} characters or fewer`, field);
  return v;
}
