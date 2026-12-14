import { Controller as Resource, Get, Post, UseGuards } from '@nestjs/common';
@Resource('notes')
export class NotesController {
  @Get()
  list() { return []; }
  @Post()
  @UseGuards(SomeGuard)
  create() {}
}
// @Get('not-a-route')
const misleading = "@Controller('fake') @Get('fake')";
