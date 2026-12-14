import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { NotesLogic } from './logic.js';
import { EntryGate } from '../unusual/entry.js';
@Controller('notes')
@UseGuards(EntryGate)
export class NotesEndpoint {
 constructor(private readonly logic: NotesLogic) {}
 @Get() list(@Req() req: {user:{id:string}}) { return this.logic.list(req.user.id); }
}
@Controller('still-here')
export class HealthEndpoint { @Get() alive() { return {existing:true}; } }
