import type { Language } from '@caredesk/shared';
import type { Request } from 'express';

export interface AuthenticatedUser {
  id: string;
  email: string;
  language: Language;
  csrf: string;
}
export interface AuthenticatedRequest extends Request { user: AuthenticatedUser }
