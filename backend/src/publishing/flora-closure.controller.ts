import { Controller, Get, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { OwnerGuard } from '../auth/owner.guard';
import { FloraClosureService } from './flora-closure.service';

@UseGuards(AuthGuard, OwnerGuard)
@Controller('flora-closure')
export class FloraClosureController {
  constructor(private readonly closure: FloraClosureService) {}

  @Get('status')
  status() { return this.closure.status(); }

  @Post('check')
  check() { return this.closure.check(); }

  @Post('close')
  close() { return this.closure.close(); }

  @Post('reopen')
  reopen() { return this.closure.reopen(); }

  @Post('site/remove')
  removeFromSite() { return this.closure.removeFromSite(); }

  @Post('site/restore')
  restoreToSite() { return this.closure.restoreToSite(); }
}
