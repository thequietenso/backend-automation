import { Body, Controller, Get, Post, Req, HttpCode, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service.js';
import { RegisterDto, LoginDto, RefreshDto, ChangePasswordDto } from './auth.dto.js';
import { Public } from './metadata.js';
import { AuthThrottleGuard } from './throttle.guard.js';
import type { AuthRequest } from './principal.provider.js';
@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}
  @Public() @Post('register') @UseGuards(AuthThrottleGuard)
  register(@Body() dto: RegisterDto) { return this.auth.register(dto); }
  @Public() @Post('login') @HttpCode(200) @UseGuards(AuthThrottleGuard)
  login(@Body() dto: LoginDto) { return this.auth.login(dto); }
  @Public() @Post('refresh') @HttpCode(200) @UseGuards(AuthThrottleGuard)
  refresh(@Body() dto: RefreshDto) { return this.auth.refresh(dto.refreshToken); }
  @Get('me')
  me(@Req() request: AuthRequest) { return this.auth.currentAccount(request.currentSubject!); }
  @Post('logout') @HttpCode(200)
  logout(@Req() request: AuthRequest) { return this.auth.logout(request.currentSubject!, request.currentSession!); }
  @Post('change-password') @HttpCode(200) @UseGuards(AuthThrottleGuard)
  changePassword(@Req() request: AuthRequest, @Body() dto: ChangePasswordDto) { return this.auth.changePassword(request.currentSubject!, dto); }
}
