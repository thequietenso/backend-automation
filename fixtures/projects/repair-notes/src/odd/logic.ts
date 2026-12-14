import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
@Injectable()
export class NotesLogic {
 constructor(private readonly prisma: PrismaService) {}
 list(ownerId: string) { return []; }
}
