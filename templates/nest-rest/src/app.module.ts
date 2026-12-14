import { Module } from '@nestjs/common';
import { PrismaModule } from './prisma/prisma.module.js';
import { ResourcesModule } from './resources.module.js';
import { AuthModule } from './auth/auth.module.js';

@Module({ imports: [PrismaModule, AuthModule, ResourcesModule] })
export class AppModule {}
