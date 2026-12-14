import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '../generated/prisma/client.js';
import { validateEnvironment } from '../environment.js';
import { authPolicy } from './policy.js';
export type Transaction = Prisma.TransactionClient;
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
@Injectable()
export class SessionService {
  private readonly config = validateEnvironment(process.env);
  private readonly jwt = new JwtService();
  digest(token: string): string { return createHmac('sha256', this.config.refreshSecret).update(token).digest('hex'); }
  matches(token: string, digest: string): boolean {
    const expected = Buffer.from(this.digest(token), 'hex'), stored = Buffer.from(digest, 'hex');
    return expected.length === stored.length && timingSafeEqual(expected, stored);
  }
  async lockUser(tx: Transaction, id: string): Promise<void> {
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${id}::uuid FOR UPDATE`;
  }
  async issue(tx: Transaction, userId: string, familyId: string = randomUUID(), expiresAt = new Date(Date.now() + authPolicy.refreshToken.lifetimeSeconds * 1000)) {
    const id = randomUUID(), refreshToken = `${id}.${randomBytes(32).toString('base64url')}`;
    await tx.session.create({ data: { id, userId, familyId, tokenHash: this.digest(refreshToken), createdAt: new Date(), expiresAt } });
    const accessToken = await this.jwt.signAsync({ sid: id }, { secret: this.config.accessSecret, algorithm: authPolicy.accessToken.algorithm,
      subject: userId, issuer: authPolicy.accessToken.issuer, audience: authPolicy.accessToken.audience, expiresIn: authPolicy.accessToken.lifetimeSeconds });
    return { accessToken, refreshToken, expiresIn: authPolicy.accessToken.lifetimeSeconds };
  }
  async verify(token: string): Promise<{ sub: string; sid: string }> {
    const claims = await this.jwt.verifyAsync<Record<string, unknown>>(token, { secret: this.config.accessSecret,
      algorithms: [authPolicy.accessToken.algorithm], issuer: authPolicy.accessToken.issuer, audience: authPolicy.accessToken.audience });
    if (typeof claims.sub !== 'string' || !uuidPattern.test(claims.sub) || typeof claims.sid !== 'string' || !uuidPattern.test(claims.sid)
      || typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || typeof claims.iat !== 'number') throw new Error('Invalid token');
    return { sub: claims.sub, sid: claims.sid };
  }
}
