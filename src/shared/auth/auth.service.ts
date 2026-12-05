import {randomUUID} from 'node:crypto';
import {DocumentType} from '@typegoose/typegoose';
import {Request} from 'express';
import {StatusCodes} from 'http-status-codes';
import {inject, injectable} from 'inversify';
import {jwtVerify, JWTPayload, SignJWT} from 'jose';
import {UserEntity} from '../../modules/user/user.entity.js';
import {UserService} from '../../modules/user/user-service.interface.js';
import {Config} from '../config/config.interface.js';
import {Component} from '../container/component.js';
import {HttpError} from '../errors/http-error.js';

export type AuthSession = {user: DocumentType<UserEntity>; sessionId: string};

@injectable()
export class AuthService {
  constructor(
    @inject(Component.UserService) private readonly users: UserService,
    @inject(Component.Config) private readonly config: Config
  ) {}

  public async issue(user: DocumentType<UserEntity>): Promise<string> {
    const sessionId = randomUUID();
    user.sessions.push(sessionId);
    await user.save();
    return new SignJWT({})
      .setProtectedHeader({alg: 'HS256', typ: 'JWT'})
      .setSubject(user.id)
      .setJti(sessionId)
      .setIssuedAt()
      .setExpirationTime('7d')
      .sign(new TextEncoder().encode(this.config.get('JWT_SECRET')));
  }

  public async optional(req: Request): Promise<AuthSession | null> {
    const header = req.get('Authorization');
    if (!header) {
      return null;
    }
    const match = /^Bearer\s+(\S+)$/i.exec(header);
    if (!match) {
      throw new HttpError(StatusCodes.UNAUTHORIZED, 'Недействительный токен');
    }
    let payload: JWTPayload;
    try {
      ({payload} = await jwtVerify(match[1], new TextEncoder().encode(this.config.get('JWT_SECRET')), {
        algorithms: ['HS256'], requiredClaims: ['sub', 'jti', 'exp']
      }));
    } catch {
      throw new HttpError(StatusCodes.UNAUTHORIZED, 'Недействительный токен');
    }
    if (typeof payload.sub !== 'string' || !/^[a-f\d]{24}$/i.test(payload.sub) || typeof payload.jti !== 'string') {
      throw new HttpError(StatusCodes.UNAUTHORIZED, 'Недействительный токен');
    }
    const user = await this.users.findById(payload.sub);
    if (!user || !user.sessions.includes(payload.jti)) {
      throw new HttpError(StatusCodes.UNAUTHORIZED, 'Недействительный токен');
    }
    return {user, sessionId: payload.jti};
  }

  public async require(req: Request): Promise<AuthSession> {
    const session = await this.optional(req);
    if (!session) {
      throw new HttpError(StatusCodes.UNAUTHORIZED, 'Требуется авторизация');
    }
    return session;
  }
}
