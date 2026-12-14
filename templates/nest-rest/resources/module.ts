import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module.js';
import { __CLASS__Controller } from './__FOLDER__.controller.js';
import { __CLASS__Service } from './__FOLDER__.service.js';
@Module({imports:[PrismaModule],controllers:[__CLASS__Controller],providers:[__CLASS__Service]})
export class __CLASS__Module {}
