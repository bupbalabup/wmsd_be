import { validationError } from "../shared/utils/ApiError.js";

export const validate = (schema) => (req, _res, next) => {
  try {
    const parsed = schema.parse({
      body: req.body ?? {},
      query: req.query,
      params: req.params,
    });
    // Express 5 req.query is a getter. Preserve parsed defaults/transforms for
    // controllers instead of relying on mutations of its temporary value.
    req.validated = parsed;
    if (parsed.body) req.body = parsed.body;
    if (parsed.query) Object.assign(req.query, parsed.query);
    if (parsed.params) Object.assign(req.params, parsed.params);
    next();
  } catch (error) {
    if (!error.issues) {
      return next(validationError("Không đọc được thông tin đã nhập. Hãy kiểm tra lại."));
    }
    const fieldErrors = error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    }));
    next(validationError(fieldErrors[0]?.message || "Hãy kiểm tra lại các mục đã nhập.", fieldErrors));
  }
};
