import { Body, Controller, Delete, Get, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { Request } from 'express';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { RequestUser, SupplyRequestsService } from './supply-requests.service';

type AuthenticatedRequest = Request & { user?: RequestUser };

/** Eksikler / İstek listesi — herkes yazar ve görür, durumu sadece sistem sahibi değiştirir */
@UseGuards(AuthGuard)
@Controller('supply-requests')
export class SupplyRequestsController {
  constructor(private readonly svc: SupplyRequestsService) {}

  @Get()
  list() { return this.svc.list(); }

  @Get('summary')
  summary() { return this.svc.summary(); }

  @Post()
  create(@Body() body: { text?: unknown; urgent?: unknown }, @Req() req: AuthenticatedRequest) { return this.svc.create(body, req.user!); }

  @UseGuards(OwnerGuard)
  @Patch(':id')
  update(@Param('id') id: string, @Body() body: { status?: unknown; ownerNote?: unknown }) { return this.svc.update(Number(id), body); }

  @Delete(':id')
  remove(@Param('id') id: string, @Req() req: AuthenticatedRequest) { return this.svc.remove(Number(id), req.user!); }
}
