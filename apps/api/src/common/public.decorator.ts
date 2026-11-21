import { SetMetadata } from '@nestjs/common';
export const IS_PUBLIC = 'caredesk:public';
export const Public = () => SetMetadata(IS_PUBLIC, true);
