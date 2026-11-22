import { BadRequestException, Body, Controller, HttpCode, Inject, Injectable, Post, UploadedFile, UseInterceptors,
  type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { CAPTURE_MAX_IMAGE_BYTES, type CapturePreviewResult } from '@caredesk/shared';
import { finalize, type Observable } from 'rxjs';
import { CurrentUser } from '../common/current-user.decorator';
import type { AuthenticatedRequest, AuthenticatedUser } from '../common/types';
import { CaptureService, type CaptureImage } from './capture.service';

/** Outer cleanup also covers failures after upload but before the service runs. */
@Injectable()
export class CaptureUploadCleanupInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest & { file?: CaptureImage }>();
    return next.handle().pipe(finalize(() => {
      if (Buffer.isBuffer(request.file?.buffer)) request.file.buffer.fill(0);
    }));
  }
}

@Controller('capture')
export class CaptureController {
  constructor(@Inject(CaptureService) private readonly capture: CaptureService) {}

  @Post('preview')
  @HttpCode(200)
  @UseInterceptors(CaptureUploadCleanupInterceptor, FileInterceptor('image', {
    // No dest/storage option: Multer's installed memory storage is used.
    limits: { fileSize: CAPTURE_MAX_IMAGE_BYTES, files: 1, fields: 2, parts: 3, fieldSize: 256 },
    fileFilter: (_request, file, callback) => {
      if (!['image/jpeg', 'image/png'].includes(file.mimetype)) return callback(new BadRequestException('Choose a JPEG or PNG image.'), false);
      callback(null, true);
    },
  }))
  preview(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown, @UploadedFile() image: CaptureImage | undefined): Promise<CapturePreviewResult> {
    return this.capture.preview(user.id, body, image);
  }
}
