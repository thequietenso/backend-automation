import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ResourceService } from '../resources/resource.service.js';
@Injectable()
export class __CLASS__Service extends ResourceService {
 constructor(prisma:PrismaService) { super(prisma,__MODEL__); }
}
