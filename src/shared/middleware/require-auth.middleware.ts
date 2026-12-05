import {NextFunction, Request, Response} from 'express';
import {AuthService} from '../auth/auth.service.js';
import {Middleware} from './middleware.interface.js';

export class RequireAuthMiddleware implements Middleware {
  constructor(private readonly auth: AuthService) {}

  public async execute(req: Request, res: Response, next: NextFunction): Promise<void> {
    res.locals.session = await this.auth.require(req);
    next();
  }
}
