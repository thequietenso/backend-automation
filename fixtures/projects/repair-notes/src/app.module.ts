import { Module } from '@nestjs/common';
import { PrismaModule } from './prisma/prisma.module.js';
import { NotesEndpoint, HealthEndpoint } from './odd/feature.js';
import { NotesLogic } from './odd/logic.js';
import { EntryGate } from './unusual/entry.js';
@Module({imports:[PrismaModule],controllers:[NotesEndpoint,HealthEndpoint],providers:[NotesLogic,EntryGate]})
export class AppModule {}
