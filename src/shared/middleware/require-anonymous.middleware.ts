import {NextFunction, Request, Response} from 'express';
import {StatusCodes} from 'http-status-codes';
import {AuthService} from '../auth/auth.service.js';
import {HttpError} from '../errors/http-error.js';
import {Middleware} from './middleware.interface.js';

export class RequireAnonymousMiddleware implements Middleware {
  constructor(private readonly auth: AuthService) {}

  public async execute(req: Request, _res: Response, next: NextFunction): Promise<void> {
    if (await this.auth.optional(req)) {
      throw new HttpError(StatusCodes.FORBIDDEN, 'Регистрация доступна только анонимным пользователям');
    }
    next();
  }
}
