import { ForbiddenException, type INestApplication } from '@nestjs/common';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { isCspReport } from './local-access/local-access';
import { isSinglePcEnv } from './typed-config/app-env';
import { TypedConfigService } from './typed-config/typed-config.service';

/** Methods that change no business or session state here, so any page may
 *  cause them. (`GET /offline/catalog` only appends cost evidence.) */
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The refusal's message: fixed, never quoting the request's headers. */
export const CROSS_SITE_MESSAGE =
    'This request did not come from the Grocery POS app.';

/**
 * Whether a request may change state, by where the browser says it came
 * from (#375). SameSite cookies don't settle this: a foreign page's form
 * needs no cookie to log its visitor in as someone else, or to make the
 * API answer with cleared session cookies, and a sibling subdomain is
 * "same-site", so its requests do carry the cookies. CORS doesn't either:
 * it only stops the page reading the answer.
 *
 * For every method but GET, HEAD and OPTIONS:
 * - An `Origin` must be exactly FRONTEND_URL's. A sibling subdomain,
 *   another port or scheme, and `null` (a sandboxed frame, a `data:` page,
 *   a no-referrer form) are refused.
 * - No `Origin` but a `Sec-Fetch-Site`: a browser that hid the origin.
 *   Refused unless it says `same-origin`.
 * - Neither: not a browser (curl, a script, a monitor). Allowed: browsers
 *   send `Origin` on every such request, and a client without the user's
 *   cookies has no session to replace.
 *
 * CSP reports are exempt: the browser itself sends them, sometimes with
 * `Origin: null`, and they touch no session.
 */
export function isForeignWrite(req: Request, frontendOrigin: string): boolean {
    if (SAFE_METHODS.has(req.method) || isCspReport(req)) return false;
    const { origin } = req.headers;
    if (origin !== undefined) return origin !== frontendOrigin;
    const site = req.headers['sec-fetch-site'];
    return site !== undefined && site !== 'same-origin';
}

/** Express middleware: a refusal goes to GlobalFilter as a 403 FORBIDDEN. */
export function requestOriginMiddleware(frontendUrl: string): RequestHandler {
    const frontendOrigin = new URL(frontendUrl).origin;
    return (req: Request, _res: Response, next: NextFunction) =>
        isForeignWrite(req, frontendOrigin)
            ? next(new ForbiddenException(CROSS_SITE_MESSAGE))
            : next();
}

/**
 * Installs the check ahead of every body parser, guard and rate limit
 * (`useBodyParsers` calls it), so a refused request is never parsed, spends
 * nobody's login attempts, reaches no handler and sets no cookie.
 *
 * Not in single-pc: `useLocalAccess` already refuses every foreign Origin
 * there, per host, and requires a header no form can send. A no-op without
 * a TypedConfigService (a bare test module), as `useLocalAccess` is.
 */
export function useRequestOrigin(app: INestApplication): void {
    let config: TypedConfigService;
    try {
        config = app.get(TypedConfigService, { strict: false });
    } catch {
        return;
    }
    if (isSinglePcEnv(config.get('APP_ENV'))) return;
    app.use(requestOriginMiddleware(config.get('FRONTEND_URL')));
}
