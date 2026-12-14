import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req, UseFilters } from '@nestjs/common';
import { __CLASS__Service } from './__FOLDER__.service.js';
import { Roles } from '../auth/metadata.js';
import type { AuthRequest } from '../auth/principal.provider.js';
import { ResourceErrors } from '../resources/errors.js';
import { NoQueryPipe } from '../resources/validation.js';
@Controller(__ROUTE__)
@UseFilters(ResourceErrors)
export class __CLASS__Controller {
 constructor(private readonly service: __CLASS__Service) {}
__METHODS__
}
