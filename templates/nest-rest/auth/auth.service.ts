import { BadRequestException, Injectable, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { SessionService, uuidPattern } from './session.service.js';
import { hashPassword, verifyPassword } from './password.js';
import { authPolicy } from './policy.js';
import type { RegisterDto, LoginDto, ChangePasswordDto } from './auth.dto.js';
const eligibleRole = (role: string): boolean => (authPolicy.roles as readonly string[]).includes(role);
const denied = () => new UnauthorizedException('Authentication failed');
const publicUser = (user: { id: string; email: string; role: string }) => ({ id: user.id, email: user.email, role: user.role });
@Injectable()
export class AuthService {
  // Same native KDF on unknown-user login, rather than a fast existence oracle.
  private readonly dummyHash = hashPassword('dummy-only-noncredential-password');
  constructor(private readonly prisma: PrismaService, private readonly sessions: SessionService) {}
  async register(dto: RegisterDto) {
    const passwordHash = await hashPassword(dto.password);
    try {
      return publicUser(await this.prisma.user.create({ data: { email: dto.email.toLowerCase(), passwordHash, role: 'user', disabled: false } }));
    } catch { throw new BadRequestException('Registration unavailable'); }
  }
  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() } });
    const valid = await verifyPassword(user?.passwordHash ?? await this.dummyHash, dto.password);
    if (!user || !valid || user.disabled || !eligibleRole(user.role)) throw denied();
    const tokens = await this.prisma.$transaction(async tx => {
      await this.sessions.lockUser(tx, user.id);
      const current = await tx.user.findUnique({ where: { id: user.id } });
      if (!current || current.disabled || !eligibleRole(current.role) || current.passwordHash !== user.passwordHash) return null;
      return this.sessions.issue(tx, user.id);
    });
    if (!tokens) throw denied();
    return tokens;
  }
  async currentAccount(subject: string) {
    if (!uuidPattern.test(subject)) throw denied();
    const user = await this.prisma.user.findUnique({ where: { id: subject }, select: { id: true, email: true, role: true, disabled: true } });
    if (!user || user.disabled || !eligibleRole(user.role)) throw denied();
    return publicUser(user);
  }
  async authenticate(token: string) {
    let claims: { sub: string; sid: string };
    try { claims = await this.sessions.verify(token); } catch { throw denied(); }
    const session = await this.prisma.session.findFirst({ where: { id: claims.sid, userId: claims.sub, revokedAt: null, rotatedAt: null, expiresAt: { gt: new Date() }, relation_userId: { disabled: false } } });
    if (!session) throw denied();
    await this.currentAccount(claims.sub);
    return claims;
  }
  async refresh(token: string) {
    const parts = typeof token === 'string' ? token.split('.') : [];
    const id = parts[0];
    if (!id || !uuidPattern.test(id) || parts.length !== 2 || !/^[A-Za-z0-9_-]{43}$/.test(parts[1]!)) throw denied();
    const observed = await this.prisma.session.findUnique({ where: { id } });
    if (!observed) throw denied();
    const tokens = await this.prisma.$transaction(async tx => {
      // User row serializes refresh, login, logout, password change and disable transitions.
      await this.sessions.lockUser(tx, observed.userId);
      const session = await tx.session.findUnique({ where: { id } });
      if (!session || !this.sessions.matches(token, session.tokenHash)) return null;
      const user = await tx.user.findUnique({ where: { id: session.userId } });
      if (!user || user.disabled || !eligibleRole(user.role) || session.revokedAt || session.rotatedAt || session.expiresAt <= new Date()) {
        await tx.session.updateMany({ where: { familyId: session.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
        return null; // commit revocation BEFORE reporting failure
      }
      await tx.session.update({ where: { id }, data: { rotatedAt: new Date(), revokedAt: new Date() } });
      return this.sessions.issue(tx, session.userId, session.familyId, session.expiresAt);
    });
    if (!tokens) throw denied();
    return tokens;
  }
  async logout(subject: string, sessionId: string) {
    await this.prisma.$transaction(async tx => {
      await this.sessions.lockUser(tx, subject);
      const session = await tx.session.findFirst({ where: { id: sessionId, userId: subject } });
      if (session) await tx.session.updateMany({ where: { userId: subject, familyId: session.familyId, revokedAt: null }, data: { revokedAt: new Date() } });
    });
    return { success: true };
  }
  async changePassword(subject: string, dto: ChangePasswordDto) {
    const user = await this.prisma.user.findUnique({ where: { id: subject } });
    if (!user || user.disabled || !await verifyPassword(user.passwordHash, dto.currentPassword)) throw denied();
    const passwordHash = await hashPassword(dto.newPassword);
    const changed = await this.prisma.$transaction(async tx => {
      await this.sessions.lockUser(tx, subject);
      const current = await tx.user.findUnique({ where: { id: subject } });
      if (!current || current.disabled || !eligibleRole(current.role) || current.passwordHash !== user.passwordHash) return false;
      await tx.user.update({ where: { id: subject }, data: { passwordHash } });
      await tx.session.updateMany({ where: { userId: subject, revokedAt: null }, data: { revokedAt: new Date() } });
      return true;
    });
    if (!changed) throw denied();
    return { success: true };
  }
}
