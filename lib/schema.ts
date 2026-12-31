import fs from 'node:fs';
import type { Request, Response } from 'express';
import nodePath from 'node:path';
import morgan from 'morgan';
import bodyparser from 'body-parser';
import Err from '@openaddresses/batch-error';
import { Kind } from '@sinclair/typebox';
import type { Static, TSchema } from '@sinclair/typebox';
import { OpenAPIV3 as Doc } from 'openapi-types'
import { Router } from 'express'
import type { RequestHandler, ErrorRequestHandler } from 'express'
import { Ajv } from 'ajv'
import type { ErrorObject } from 'ajv'
import addFormatsModule from 'ajv-formats'
import type { RequestValidation, NormalizedBody, RouteSecurity, SecurityRequirement, SecurityHandlers, SecurityLocals } from './types.js';
import { normalizeBody, matchContentType, isObject } from './types.js';
import type { OpenAPIDocumentInput } from './openapi.js'
import SchemaAPI from './api.js';
import Docs from './openapi.js';

const ajv = new Ajv({
    strict: false,
    allErrors: true,
    useDefaults: true,
    removeAdditional: 'all',
    coerceTypes: true,
    discriminator: true
});

// oxlint-disable-next-line typescript/no-unsafe-call
addFormatsModule.default(ajv);

export type ErrorListItem = { type: 'Body' | 'Query' | 'Params'; errors: ErrorObject[] };

/**
 * A request or response validator - with the `lazy` option the underlying
 * ajv validator is only compiled the first time it is called
 */
export type Validator = {
    (data: unknown): boolean;
    errors?: ErrorObject[] | null;
};

/**
 * Per-route body validation state, compiled once at route registration:
 * ajv validators keyed by content-type, the normalized map used for
 * content-type matching, and the precomputed supported-types string
 * used in error messages.
 */
export type CompiledBodyValidation = {
    validators: Map<string, true | Validator>;
    matcher: NormalizedBody;
    supported: string;
};

type RouteMethod =
    | Doc.HttpMethods.GET
    | Doc.HttpMethods.DELETE
    | Doc.HttpMethods.POST
    | Doc.HttpMethods.PATCH
    | Doc.HttpMethods.PUT;

const MAX_LOGGED_RESPONSE = 4096;

/**
 * Deep-clone a value following JSON.stringify semantics: toJSON() support
 * (Date => ISO string), undefined/function/symbol omission, NaN/Infinity
 * => null, and circular reference detection. Response validation needs the
 * serialized shape of the payload (Dates must already be strings), and ajv's
 * removeAdditional/useDefaults mutate the object they validate, so the
 * caller's object must be protected. A single-pass clone does both without
 * the cost of JSON.parse(JSON.stringify()) building an intermediate string.
 */
function hasToJSON(value: unknown): value is { toJSON: () => unknown } {
    return isObject(value) && typeof value.toJSON === 'function';
}

function jsonClone(input: unknown, seen: Set<object> = new Set()): unknown {
    const value = hasToJSON(input) ? input.toJSON() : input;

    if (value === null) return null;

    switch (typeof value) {
        case 'string':
        case 'boolean':
            return value;
        case 'number':
            return Number.isFinite(value) ? value : null;
        case 'bigint':
            throw new TypeError('Do not know how to serialize a BigInt');
        case 'object':
            break;
        // Omitted, as in JSON.stringify
        case 'undefined':
        case 'function':
        case 'symbol':
            return undefined;
    }

    if (seen.has(value)) throw new TypeError('Converting circular structure to JSON');
    seen.add(value);

    let out: unknown;
    if (Array.isArray(value)) {
        const arr: Array<unknown> = [];
        for (let i = 0; i < value.length; i++) {
            arr.push(jsonClone(value[i], seen) ?? null);
        }
        out = arr;
    } else {
        const obj: Record<string, unknown> = {};
        const entries: Array<[string, unknown]> = Object.entries(value);
        for (const [key, child] of entries) {
            const v = jsonClone(child, seen);
            if (v !== undefined) obj[key] = v;
        }
        out = obj;
    }

    seen.delete(value);
    return out;
}

function isSecurity(value: unknown): value is ReadonlyArray<SecurityRequirement> {
    return Array.isArray(value) && value.every((entry) => isObject(entry));
}

function isRouteModule(value: unknown): value is { default: (schema: unknown, config: unknown) => unknown } {
    return isObject(value) && typeof value.default === 'function';
}

/**
 * Final error handler of every route: anything a body parser or handler
 * throws is returned as a batch-error JSON body rather than Express's HTML
 * error page. Only errors that are already public (a batch-error, or a 4xx
 * http-error marked `expose`) keep their status and message
 */
const errorHandler: ErrorRequestHandler = (err: unknown, _req, res, _next) => {
    if (isObject(err) && !Object.hasOwn(err, 'safe')) {
        const status = Number(err.status);

        if (err.expose === true && status >= 400 && status < 500) {
            Err.respond(new Err(status, null, String(err.message), false), res);
            return;
        }

        console.error(err);

        if (res.headersSent) {
            res.end();
            return;
        }

        res.status(500).json({ status: 500, message: 'Internal Server Error', messages: [] });
        return;
    }

    Err.respond(err, res);
};

/**
 * @class
 *
 * @param {Object} router Express Router Object
 * @param {Object}          opts Options Object
 * @param {object}          [opts.logging] disable logging with false, or pass morgan options
 * @param {string|Function} [opts.logging.format=combined] morgan format name, format string, or format function
 * @param {number}          [opts.limit=50] body size limit in mb
 * @param {object}          [opts.openapi] OpenAPI Base Document
 * @param {object}          [opts.prefix] API string Prefix
 * @param {object}          [opts.error] Error Schemas
 * @param {boolean}         [opts.lazy=false] Compile each validator on first use instead of at route registration
 *
 * @param {URL} [opts.apidoc] apidoc file location
 */
// oxlint-disable-next-line typescript/no-empty-object-type, typescript/ban-types
export default class Schemas<THandlers extends SecurityHandlers = {}> {
    router: Router;
    docs: Docs;
    prefix: string;
    error: Record<number, TSchema>;
    schemas: Map<string, RequestValidation<TSchema, TSchema, TSchema, TSchema>>
    securityHandlers?: THandlers;
    parsers: Array<RequestHandler>;
    lazy: boolean;
    private deferred: Map<string, () => void>;

    validationError(method: Doc.HttpMethods, path: string) {
        return new Err(400, null, `Validation Error ${method.toUpperCase()} ${path}`);
    }

    /**
     * Build the validator for a schema. With the `lazy` option the ajv
     * compile is deferred until the validator is first called, or until
     * `compile()` is called
     */
    private validator(schema: TSchema, label: string): Validator {
        if (!this.lazy) return ajv.compile(schema);

        let compiled: Validator | undefined;

        const resolve = (): Validator => {
            if (!compiled) {
                compiled = ajv.compile(schema);
                this.deferred.delete(label);
            }

            return compiled;
        };

        const validator: Validator = (data) => {
            const fn = resolve();
            const valid = fn(data);
            validator.errors = fn.errors;
            return valid;
        };

        this.deferred.set(label, () => { resolve(); });

        return validator;
    }

    /**
     * Compile every validator deferred by the `lazy` option, throwing on the
     * first schema that fails to compile
     */
    compile(): void {
        for (const [label, resolve] of this.deferred) {
            try {
                resolve();
            } catch (err) {
                throw new Error(`${label}: ` + String(err), { cause: err });
            }
        }
    }

    /**
     * Compile body validators keyed by content-type. Returns null when no
     * body validation is configured. Each validator entry is either `true`
     * (any body accepted for this content-type) or a compiled ajv validator.
     * The content-type matcher and supported-types error string are
     * precomputed here so no per-request allocation is needed.
     */
    compileBodyValidators(
        body: RequestValidation<TSchema, TSchema, TSchema, TSchema>['body'],
        label = 'Body'
    ): CompiledBodyValidation | null {
        const normalized = normalizeBody(body);
        if (!normalized) return null;

        const validators = new Map<string, true | Validator>();
        for (const ct of Object.keys(normalized)) {
            const schema = normalized[ct].schema;
            if (schema === true || schema === undefined) {
                validators.set(ct, true);
            } else {
                validators.set(ct, this.validator(schema, `${label} (${ct})`));
            }
        }

        return {
            validators,
            matcher: normalized,
            supported: Object.keys(normalized).join(', ')
        };
    }

    /**
     * Validate the incoming request body against the compiled validation
     * state for the route. Pushes a Body error onto `errors` if validation
     * fails; returns an Err to respond with for an unsupported content-type.
     *
     * If `opts.required` is false and the request has no body / no
     * content-type, validation is skipped.
     */
    validateBody(
        req: Request,
        compiled: CompiledBodyValidation,
        errors: Array<ErrorListItem>,
        opts: { required?: boolean } = {}
    ): Err | null {
        const raw = (req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        const required = opts.required !== false;

        if (!raw && !required) return null;

        const matched = matchContentType(raw, compiled.matcher);
        const validator = matched ? compiled.validators.get(matched) : undefined;

        if (validator === undefined) {
            return new Err(400, null, `Content-Type ${raw || '(none)'} not supported. Supported: ${compiled.supported}`);
        }

        if (validator !== true && !validator(req.body)) {
            errors.push({ type: 'Body', errors: validator.errors ?? [] });
        }

        return null;
    }

    constructor(
        router: Router,
        opts: {
            prefix?: string;
            logging?: boolean | (morgan.Options<Request, Response> & {
                format?: string | morgan.FormatFn<Request, Response>;
            });
            limit?: number;
            error?: Record<number, TSchema>;
            openapi?: OpenAPIDocumentInput;
            securityHandlers?: THandlers;
            lazy?: boolean;
        } = {}
    ) {
        const given: unknown = router;
        if (given === undefined || given === null) throw new Error('Router Param Required');

        this.router = router;

        this.prefix = opts.prefix || '';
        this.securityHandlers = opts.securityHandlers;
        this.lazy = opts.lazy === true;
        this.deferred = new Map();

        if (opts.logging !== false) {
            const { format = 'combined', ...morganOptions } = typeof opts.logging === 'object' ? opts.logging : {};

            this.router.use(typeof format === 'string' ? morgan(format, morganOptions) : morgan(format, morganOptions));
        }

        // Applied per route, after its security handlers, so a request is never parsed before it is authorized
        const limit = `${opts.limit === undefined || opts.limit === 0 || Number.isNaN(opts.limit) ? 50 : opts.limit}mb`;

        this.parsers = [
            bodyparser.urlencoded({ extended: true, limit }),
            bodyparser.json({ limit }),
            bodyparser.text({
                limit,
                type: ['text/*', 'application/xml', 'application/*+xml']
            }),
            bodyparser.raw({
                limit,
                type: ['application/octet-stream']
            })
        ];

        this.error = opts.error ?? {};

        this.docs = new Docs(opts.openapi, {
            prefix: this.prefix,
            error: this.error
        });

        this.schemas = new Map();

        if (this.securityHandlers && this.docs.base.security) {
            this.checkSecurity(this.documentSecurity(), 'Document level security');
        }
    }

    private documentSecurity(): RouteSecurity {
        const security = this.docs.base.security;
        return isSecurity(security) ? security : undefined;
    }

    /**
     * With security enforced every scheme a route names must be documented
     * and have a handler, so a misspelt scheme fails at startup
     */
    private checkSecurity(security: RouteSecurity, label: string): ReadonlyArray<SecurityRequirement> {
        if (!security) {
            throw new Error(`${label} must declare security when securityHandlers are set - use [] for a public route`);
        }

        const schemes = this.docs.base.components.securitySchemes ?? {};

        for (const requirement of security) {
            const names = Object.keys(requirement).filter(name => requirement[name] !== undefined);
            if (names.length === 0) throw new Error(`${label} has an empty Security Requirement - use [] for a public route`);

            for (const name of names) {
                if (!Object.hasOwn(schemes, name)) {
                    throw new Error(`${label} references unknown security scheme: ${name}`);
                } else if (!this.securityHandlers || !Object.hasOwn(this.securityHandlers, name)) {
                    throw new Error(`${label} references security scheme without a handler: ${name}`);
                }
            }
        }

        return security;
    }

    /**
     * Find the first Security Requirement the request satisfies and return
     * its principals keyed by scheme. A 403 is preferred over a 401 when
     * nothing is satisfied, as the caller was at least identified
     */
    private async authorize(
        req: Request,
        res: Response,
        security: ReadonlyArray<SecurityRequirement>,
        route: { method: string; path: string }
    ): Promise<Record<string, unknown>> {
        if (security.length === 0) return {};

        const handlers: SecurityHandlers | undefined = this.securityHandlers;
        if (!handlers) throw new Error('Security Handlers are not configured');

        let failure: { status: number; error: unknown } | undefined;

        for (const requirement of security) {
            const auth: Record<string, unknown> = {};
            let satisfied = true;

            for (const name of Object.keys(requirement)) {
                const scopes = requirement[name];
                if (scopes === undefined) continue;

                let error: { status: number; error: unknown } | undefined;

                try {
                    const principal: unknown = await handlers[name](req, [...scopes], route);

                    if (principal === null || principal === undefined || principal === false) {
                        error = { status: 401, error: new Err(401, null, 'Authentication Required') };
                    } else {
                        auth[name] = principal;
                    }
                } catch (err) {
                    const status = isObject(err) ? Number(err.status) : Number.NaN;
                    if (status !== 401 && status !== 403) throw err;
                    error = { status, error: err };
                }

                if (error) {
                    if (!failure || (error.status === 403 && failure.status !== 403)) failure = error;
                    satisfied = false;
                    break;
                }
            }

            if (satisfied) return auth;
        }

        if (failure?.status === 401) {
            const schemes: Record<string, unknown> = this.docs.base.components.securitySchemes ?? {};
            const challenges = new Set<string>();

            for (const requirement of security) {
                for (const name of Object.keys(requirement)) {
                    const scheme = schemes[name];
                    if (isObject(scheme) && scheme.type === 'http' && typeof scheme.scheme === 'string' && scheme.scheme !== '') {
                        challenges.add(scheme.scheme.charAt(0).toUpperCase() + scheme.scheme.slice(1).toLowerCase());
                    }
                }
            }

            if (challenges.size > 0) res.setHeader('WWW-Authenticate', Array.from(challenges).join(', '));
        }

        throw failure?.error;
    }

    normalizeValidation<TParams extends TSchema, TQuery extends TSchema, TBody extends TSchema, TResponse extends TSchema, TSecurity extends RouteSecurity = RouteSecurity>(
        opts: RequestValidation<TParams, TQuery, TBody, TResponse, TSecurity> = {}
    ): RequestValidation<TParams, TQuery, TBody, TResponse, TSecurity> {
        return {
            deprecated: false,
            ...opts
        };
    }

    async api() {
        await SchemaAPI(this);
    }

    /**
     * Load routes directory. All .js files in the given directory will be loaded (ES Module)
     * and the default method run
     *
     * @param {String}  dirpath     Directory to load
     * @param {object}  config      Config Object
     * @param {Object}  opts        Options Object
     * @param {boolean} opts.silent     Squelch StdOut
     */
    // oxlint-disable-next-line typescript/no-unnecessary-type-parameters
    async load<T>(dirpath: string | URL, config: T, opts?: {
        silent: boolean;
    }) {
        const dir = dirpath instanceof URL ? dirpath.pathname : dirpath;

        const routes: Array<unknown> = [];

        // Load dynamic routes directory
        for (const r of fs.readdirSync(dir)) {
            if (opts?.silent !== true) console.log(`ok - loaded routes/${r}`);
            if (!['.ts', '.js'].includes(nodePath.parse(r).ext)) continue;

            const route: unknown = await import(nodePath.resolve(dir, r));
            if (!isRouteModule(route)) throw new TypeError(`routes/${r} does not have a default export function`);

            routes.push(route.default(this, config));
        }

        await Promise.all(routes);

        this.not_found();
    }

    /**
     * Load a blueprint into the router
     *
     * @param {Object}  bp_funcion  Blueprint Function to init instances
     * @param {object}  config      Config Object
     * @param {Object}  opts        Options Object
     * @param {boolean} opts.silent     Squelch StdOut
     */
    async blueprint<T>(bp_fn: (schema: Schemas<THandlers>, config?: T) => Promise<void>, config?: T, opts?: {
        silent: boolean;
    }) {
        if (opts?.silent !== true) console.log(`ok - loaded blueprint`);
        await bp_fn(this, config);
    }

    /**
     * Compile the response validator for a route. Type.Any and Type.Unknown
     * impose no constraints, so they are skipped entirely — routes with an
     * open response schema (or none) bypass response validation and its
     * clone at request time.
     */
    private compileResponseValidation(res: TSchema | undefined, label: string): Validator | null {
        if (!res) return null;
        if (res[Kind] === 'Any' || res[Kind] === 'Unknown') return null;
        return this.validator(res, label);
    }

    /**
     * Shared route registration: compiles all validators once, then installs
     * a request handler that validates params/query/body and — only when a
     * response schema requires it — wraps res.json with response validation.
     */
    private route<TParams extends TSchema, TQuery extends TSchema, TBody extends TSchema, TResponse extends TSchema, TSecurity extends RouteSecurity>(
        method: RouteMethod,
        path: string,
        opts: RequestValidation<TParams, TQuery, TBody, TResponse, TSecurity>,
        handler: RequestHandler<Static<TParams>, Static<TResponse>, Static<TBody>, Static<TQuery>, SecurityLocals<THandlers, TSecurity>>,
        allowBody: boolean
    ): void {
        const methodUpper = method.toUpperCase();

        try {
            const validation = this.normalizeValidation(opts);

            this.docs.push({ method, path }, validation);
            this.schemas.set(`${methodUpper} ${path}`, validation);

            const route = `${methodUpper} ${path}`;
            const resValidation = this.compileResponseValidation(validation.res, `${route}: Response`);
            const paramsValidation = validation.params ? this.validator(validation.params, `${route}: Params`) : undefined;
            const queryValidation = validation.query ? this.validator(validation.query, `${route}: Query`) : undefined;

            let bodyValidation: CompiledBodyValidation | null = null;
            if (allowBody) {
                bodyValidation = this.compileBodyValidators(validation.body, `${route}: Body`);
            } else if (validation.body) {
                throw new Error(`Body not allowed`);
            }

            const security = this.securityHandlers
                ? this.checkSecurity(validation.security ?? this.documentSecurity(), `${methodUpper} ${path}`)
                : null;
            const authorizeRoute = { method: methodUpper, path };

            const validated: RequestHandler = (req, res, next) => {
                // Ref: https://github.com/cdimascio/express-openapi-validator/issues/969
                Object.defineProperty(req, 'query', {
                    writable: true,
                    value: { ...req.query },
                })

                const errors: Array<ErrorListItem> = [];
                if (paramsValidation && !paramsValidation(req.params)) errors.push({ type: 'Params', errors: paramsValidation.errors ?? [] });
                if (queryValidation && !queryValidation(req.query)) errors.push({ type: 'Query', errors: queryValidation.errors ?? [] });
                if (bodyValidation) {
                    const ctErr = this.validateBody(req, bodyValidation, errors, { required: validation.bodyRequired });
                    if (ctErr) {
                        Err.respond(ctErr, res);
                        return undefined;
                    }
                }
                if (errors.length > 0) {
                    Err.respond(this.validationError(method, path), res, errors);
                    return undefined;
                }

                if (resValidation) {
                    const json = res.json;
                    res.json = function(obj: unknown) {
                        if (res.statusCode !== 200) return json.call(this, obj);

                        // Date => String needs to happen before validation
                        const cloned = jsonClone(obj);
                        if (!resValidation(cloned)) {
                            res.status(400);
                            const logged = JSON.stringify(cloned);
                            console.error(`Response Validation Error: ${methodUpper} ${path}: ${logged && logged.length > MAX_LOGGED_RESPONSE ? logged.slice(0, MAX_LOGGED_RESPONSE) + '... (truncated)' : logged}`);
                            return json.call(this, { type: 'Response', errors: resValidation.errors ?? [] });
                        }

                        return json.call(this, cloned);
                    };
                }

                // oxlint-disable-next-line typescript/no-unsafe-type-assertion
                return (handler as unknown as RequestHandler)(req, res, next);
            };

            const chain: Array<RequestHandler | ErrorRequestHandler> = [...this.parsers, validated, errorHandler];

            if (security) {
                const authorizer: RequestHandler = (req, res, next) => {
                    void (async () => {
                        try {
                            res.locals.auth = await this.authorize(req, res, security, authorizeRoute);
                        } catch (err) {
                            Err.respond(err, res);
                            return;
                        }

                        next();
                    })();
                };

                chain.unshift(authorizer);
            }

            this.router[method as 'get' | 'delete' | 'post' | 'patch' | 'put'](path, ...chain);
        } catch (err) {
            const label = methodUpper.charAt(0) + methodUpper.slice(1).toLowerCase();
            throw new Error(`${label}: ${path}: ` + String(err), { cause: err })
        }
    }

    async get<TParams extends TSchema, TQuery extends TSchema, TBody extends TSchema, TResponse extends TSchema, TSecurity extends RouteSecurity = undefined>(
        path: string,
        opts: RequestValidation<TParams, TQuery, TBody, TResponse, TSecurity> = {},
        handler: RequestHandler<Static<TParams>, Static<TResponse>, Static<TBody>, Static<TQuery>, SecurityLocals<THandlers, TSecurity>>
    ) {
        this.route(Doc.HttpMethods.GET, path, opts, handler, false);
    }

    async delete<TParams extends TSchema, TQuery extends TSchema, TBody extends TSchema, TResponse extends TSchema, TSecurity extends RouteSecurity = undefined>(
        path: string,
        opts: RequestValidation<TParams, TQuery, TBody, TResponse, TSecurity> = {},
        handler: RequestHandler<Static<TParams>, Static<TResponse>, Static<TBody>, Static<TQuery>, SecurityLocals<THandlers, TSecurity>>
    ) {
        this.route(Doc.HttpMethods.DELETE, path, opts, handler, false);
    }

    async post<TParams extends TSchema, TQuery extends TSchema, TBody extends TSchema, TResponse extends TSchema, TSecurity extends RouteSecurity = undefined>(
        path: string,
        opts: RequestValidation<TParams, TQuery, TBody, TResponse, TSecurity> = {},
        handler: RequestHandler<Static<TParams>, Static<TResponse>, Static<TBody>, Static<TQuery>, SecurityLocals<THandlers, TSecurity>>
    ) {
        this.route(Doc.HttpMethods.POST, path, opts, handler, true);
    }

    async patch<TParams extends TSchema, TQuery extends TSchema, TBody extends TSchema, TResponse extends TSchema, TSecurity extends RouteSecurity = undefined>(
        path: string,
        opts: RequestValidation<TParams, TQuery, TBody, TResponse, TSecurity> = {},
        handler: RequestHandler<Static<TParams>, Static<TResponse>, Static<TBody>, Static<TQuery>, SecurityLocals<THandlers, TSecurity>>
    ) {
        this.route(Doc.HttpMethods.PATCH, path, opts, handler, true);
    }

    async put<TParams extends TSchema, TQuery extends TSchema, TBody extends TSchema, TResponse extends TSchema, TSecurity extends RouteSecurity = undefined>(
        path: string,
        opts: RequestValidation<TParams, TQuery, TBody, TResponse, TSecurity> = {},
        handler: RequestHandler<Static<TParams>, Static<TResponse>, Static<TBody>, Static<TQuery>, SecurityLocals<THandlers, TSecurity>>
    ) {
        this.route(Doc.HttpMethods.PUT, path, opts, handler, true);
    }

    not_found() {
        this.router.all('*path', (req, res) => {
            res.status(404).json({
                status: 404,
                message: 'API endpoint does not exist!',
                messages: []
            });
        });
    }


    query(method: string, url: string): {
        deprecated?: boolean;
        query?: object;
        body?: object;
        res?: object;
    } {
        const validation = this.schemas.get(`${method} ${url}`);
        if (!validation) return {};

        const schema: unknown = JSON.parse(JSON.stringify(validation));
        if (!isObject(schema)) return {};

        return {
            deprecated: typeof schema.deprecated === 'boolean' ? schema.deprecated : undefined,
            query: isObject(schema.query) ? schema.query : undefined,
            body: isObject(schema.body) ? schema.body : undefined,
            res: isObject(schema.res) ? schema.res : undefined
        };
    }

    list(): {
        [k: string]: {
            body: boolean;
            query: boolean;
            res: boolean;
        }
    } {
        const lite: {
            [k: string]: {
                body: boolean;
                query: boolean;
                res: boolean;
            }
        } = {};

        for (const [key, schema] of this.schemas) {
            lite[key] = {
                body: schema.body !== undefined,
                query: schema.query !== undefined,
                res: schema.res !== undefined
            };
        }

        return lite;
    }
}
