import { ArgumentsHost, Catch, HttpException, HttpStatus, Logger, type ExceptionFilter } from '@nestjs/common';
import type { Response } from 'express';

@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);
  catch(exception: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (exception instanceof HttpException) {
      const payload = exception.getResponse();
      response.status(exception.getStatus()).json(typeof payload === 'string' ? { statusCode: exception.getStatus(), message: payload } : payload);
      return;
    }
    // Provider/SQL error objects can contain tokens, query values, and message contents.
    // Log only a fixed classification, never exception.message/stack/request.
    this.logger.error('Request failed due to an internal or upstream error.');
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: 'CareDesk could not complete this request. Check service connectivity and try again.',
    });
  }
}
