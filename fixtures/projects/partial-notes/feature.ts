import {Controller, Get} from '@nestjs/common';
import {NotesLogic} from './nested/logic.js';
@Controller('notes')
export class NotesEndpoint {
 @Get() list() { return this.logic.list(); }
 constructor(private readonly logic: NotesLogic) {}
}
