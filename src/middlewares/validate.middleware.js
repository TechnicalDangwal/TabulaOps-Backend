import { UnprocessableError } from '../utils/errors.js';

export function validate({ body, query, params } = {}) {
  return (req, _res, next) => {
    const errors = [];

    if (body) {
      const parsed = body.safeParse(req.body);
      if (!parsed.success) {
        errors.push(...formatIssues(parsed.error.issues, 'body'));
      } else {
        req.body = parsed.data;
      }
    }

    if (query) {
      const parsed = query.safeParse(req.query);
      if (!parsed.success) {
        errors.push(...formatIssues(parsed.error.issues, 'query'));
      } else {
        req.query = parsed.data;
      }
    }

    if (params) {
      const parsed = params.safeParse(req.params);
      if (!parsed.success) {
        errors.push(...formatIssues(parsed.error.issues, 'params'));
      } else {
        req.params = parsed.data;
      }
    }

    if (errors.length > 0) {
      return next(new UnprocessableError('Request validation failed', 'VALIDATION_ERROR', errors));
    }

    return next();
  };
}

function formatIssues(issues, location) {
  return issues.map((issue) => ({
    location,
    field: issue.path.join('.') || location,
    message: issue.message,
  }));
}
