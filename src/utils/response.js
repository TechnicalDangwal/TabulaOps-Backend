export function sendSuccess(res, { message = 'Operation completed successfully', data = null, meta = undefined, statusCode = 200 } = {}) {
  const payload = {
    success: true,
    message,
    data,
  };
  if (meta !== undefined) {
    payload.meta = meta;
  }
  return res.status(statusCode).json(payload);
}

export function sendCreated(res, { message = 'Resource created successfully', data = null, meta = undefined } = {}) {
  return sendSuccess(res, { message, data, meta, statusCode: 201 });
}

export function sendPaginated(res, { message = 'Records retrieved successfully', items = [], page = 1, limit = 20, total = 0, extraMeta = {} } = {}) {
  const totalPages = Math.max(1, Math.ceil(total / Math.max(1, limit)));
  return sendSuccess(res, {
    message,
    data: items,
    meta: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
      ...extraMeta,
    },
  });
}

export function sendError(res, { message = 'An unexpected error occurred', code = 'INTERNAL_ERROR', statusCode = 500, errors = undefined } = {}) {
  const payload = {
    success: false,
    message,
    code,
  };
  if (errors && errors.length > 0) {
    payload.errors = errors;
  }
  return res.status(statusCode).json(payload);
}
