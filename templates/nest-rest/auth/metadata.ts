import { SetMetadata } from '@nestjs/common';
export const PUBLIC = 'backend-kit.public';
export const ROLE_POLICY = 'backend-kit.roles';
export const Public = () => SetMetadata(PUBLIC, true);
export const Roles = (...roles: string[]) => SetMetadata(ROLE_POLICY, roles);
