import { DiscoveryModule } from '@nestjs/core';
import { PermissionsService } from './permissions.service.ts';
import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller.ts';
import { AuthService } from './auth.service.ts';
import { MfaService } from './mfa.service.ts';
import { ResetService } from './reset.service.ts';
import { SignupService } from './signup.service.ts';
import { TokenService } from './tokens.ts';

@Module({ imports: [DiscoveryModule], controllers: [AuthController], providers: [AuthService, MfaService, PermissionsService, ResetService, SignupService, TokenService], exports: [TokenService] })
export class AuthModule {}
