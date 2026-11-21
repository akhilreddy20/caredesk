import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? value as Record<string, unknown> : undefined;
}

/** Never pass Google/Gaxios errors through: their request config can contain credentials. */
export function googleError(error: unknown, provider: 'Drive' | 'Gmail'): HttpException {
  if (error instanceof HttpException) return error;
  const outer = record(error);
  const response = record(outer?.response);
  const data = record(response?.data);
  const details = record(data?.error);
  const status = Number(response?.status ?? outer?.code ?? details?.code);
  const errors = Array.isArray(details?.errors) ? details.errors : [];
  const reasons = errors.map((entry: unknown) => String(record(entry)?.reason ?? ''));

  if (status === 401 || data?.error === 'invalid_grant') {
    return new UnauthorizedException({
      code: 'GOOGLE_RECONNECT_REQUIRED',
      message: 'Your Google connection has expired. Sign in with Google again to reconnect.',
    });
  }
  if (status === 429 || reasons.some((reason) => /rateLimit|quota|dailyLimit/i.test(reason))) {
    return new ServiceUnavailableException({
      code: 'GOOGLE_RATE_LIMITED',
      message: `${provider} is temporarily rate limiting requests. Please retry shortly.`,
    });
  }
  if (status === 400) {
    return new BadRequestException({
      code: 'GOOGLE_INVALID_REQUEST',
      message: `${provider} could not use this query or page token. Check the query or refresh from the first page.`,
    });
  }
  if (status === 403) {
    return new ForbiddenException({
      code: 'GOOGLE_ACCESS_DENIED',
      message: `${provider} access was denied. Check API enablement and grant both read-only permissions when reconnecting.`,
    });
  }
  if (status === 404) {
    return new NotFoundException(`${provider} item is no longer available to this Google account.`);
  }
  return new ServiceUnavailableException({
    code: 'GOOGLE_UNAVAILABLE',
    message: `${provider} is unavailable. Please try again shortly.`,
  });
}
