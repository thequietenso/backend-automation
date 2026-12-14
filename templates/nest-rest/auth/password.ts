import * as argon2 from 'argon2';
import { BadRequestException } from '@nestjs/common';
import { authPolicy } from './policy.js';
export function validatePassword(password: string): void {
  if (typeof password !== 'string' || password.length < authPolicy.passwordPolicy.minLength || password.length > authPolicy.passwordPolicy.maxLength) throw new BadRequestException('Invalid password policy');
}
export async function hashPassword(password: string): Promise<string> {
  validatePassword(password);
  return argon2.hash(password, { type: argon2.argon2id, memoryCost: authPolicy.passwordPolicy.memoryKiB, timeCost: authPolicy.passwordPolicy.iterations, parallelism: authPolicy.passwordPolicy.parallelism, hashLength: 32 });
}
export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try { return await argon2.verify(hash, password); } catch { return false; }
}
