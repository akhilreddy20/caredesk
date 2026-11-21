import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

@Injectable()
export class CryptoService {
  private readonly key: Buffer;
  constructor(config: ConfigService) {
    this.key = Buffer.from(config.getOrThrow<string>('TOKEN_ENCRYPTION_KEY'), 'base64');
    if (this.key.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must contain exactly 32 bytes');
  }
  encrypt(value: string, googleId: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(`caredesk:refresh:v1:${googleId}`));
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.');
  }
  decrypt(value: string, googleId: string): string {
    const [version, ivEncoded, tagEncoded, dataEncoded, extra] = value.split('.');
    if (version !== 'v1' || !ivEncoded || !tagEncoded || !dataEncoded || extra) throw new Error('Invalid encrypted credential');
    const iv = Buffer.from(ivEncoded, 'base64url');
    const tag = Buffer.from(tagEncoded, 'base64url');
    if (iv.length !== 12 || tag.length !== 16) throw new Error('Invalid encrypted credential');
    const decipher = createDecipheriv('aes-256-gcm', this.key, iv);
    decipher.setAAD(Buffer.from(`caredesk:refresh:v1:${googleId}`));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(dataEncoded, 'base64url')), decipher.final()]).toString('utf8');
  }
}
