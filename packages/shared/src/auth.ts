import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import { jwtVerify, SignJWT } from 'jose';

export type Role = 'candidate' | 'board-admin' | 'hub' | 'department' | 'ops';
export interface AuthClaims {
  sub: string;
  role: Role;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthClaims;
      rawBody?: Buffer;
    }
  }
}

export function readSecret(name: string): string {
  return readFileSync(join(process.env.SECRETS_DIR ?? '/secrets', `${name}.key`), 'utf8').trim();
}

let jwtKey: Uint8Array | undefined;
const key = () => (jwtKey ??= new TextEncoder().encode(readSecret('jwt')));

export async function signToken(claims: AuthClaims, ttlSec = 3600): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ role: claims.role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(claims.sub)
    .setIssuedAt(now)
    .setExpirationTime(now + ttlSec)
    .sign(key());
}

export async function verifyToken(token: string): Promise<AuthClaims> {
  const { payload } = await jwtVerify(token, key(), { algorithms: ['HS256'] });
  if (typeof payload.sub !== 'string' || typeof payload.role !== 'string') throw new Error('malformed token');
  return { sub: payload.sub, role: payload.role as Role };
}

type Middleware = (req: Request, res: Response, next: NextFunction) => void | Promise<void>;

const deny = (res: Response, status: 401 | 403 | 404) =>
  void res.status(status).json({ error: status === 401 ? 'unauthenticated' : status === 403 ? 'forbidden' : 'not_found' });

/** Reads a bearer token if present; guards decide whether one is required. */
const authenticate: Middleware = async (req, _res, next) => {
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) {
    try {
      req.auth = await verifyToken(header.slice(7));
    } catch {
      req.auth = undefined;
    }
  }
  next();
};

export const guard = {
  authenticate,
  public: ((_req, _res, next) => next()) as Middleware,
  role:
    (...roles: Role[]): Middleware =>
    (req, res, next) => {
      if (!req.auth) return deny(res, 401);
      if (!roles.includes(req.auth.role)) return deny(res, 403);
      next();
    },
  /** A candidate may only reach their own resources; board admins and ops may reach any. */
  ownCandidate:
    (param: string): Middleware =>
    (req, res, next) => {
      if (!req.auth) return deny(res, 401);
      const { role, sub } = req.auth;
      if (role === 'board-admin' || role === 'ops') return next();
      if (role === 'candidate' && sub === req.params[param]) return next();
      deny(res, 403);
    },
  /** Clock and fault switches: ops only, and only when the deployment enables them. */
  faults: ((req, res, next) => {
    if (!req.auth) return deny(res, 401);
    if (process.env.FAULTS_ENABLED !== 'true') return deny(res, 404);
    if (req.auth.role !== 'ops') return deny(res, 403);
    next();
  }) as Middleware,
};
