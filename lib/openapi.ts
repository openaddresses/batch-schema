import { OpenAPIV3 as Doc } from 'openapi-types'
import type { RequestValidation } from './types.js';
import { normalizeBody, isObject } from './types.js';
import type { TSchema } from '@sinclair/typebox';

export type OpenAPIDocumentInput = {
    openapi?: string,
    info?: {
        title: string;
        version: string;
        [k: string]: string;
    },
    paths?: Record<string, Record<string, unknown>>;
    components?: {
        schemas?: Record<string, object>
        securitySchemes?: Record<string, object>
    },
    security?: Array<unknown>
}

export type OpenAPIDocument = {
    openapi: string,
    info: {
        title: string;
        version: string;
        [k: string]: string;
    },
    paths: Record<string, Record<string, unknown>>,
    components: {
        schemas?: Record<string, object>
        securitySchemes?: Record<string, object>
    },
    security?: Array<unknown>
}

function isSchemaObject(value: unknown): value is Doc.SchemaObject {
    return isObject(value);
}

/** The properties of an object schema - empty for anything else */
function properties(schema: TSchema | undefined): Array<[string, Doc.SchemaObject]> {
    if (schema?.type !== 'object') return [];

    const props: unknown = schema.properties;
    if (!isObject(props)) return [];

    const out: Array<[string, Doc.SchemaObject]> = [];
    for (const [name, prop] of Object.entries(props)) {
        if (isSchemaObject(prop)) out.push([name, prop]);
    }

    return out;
}

/**
 * @class
 */
export default class Docs {
    base: OpenAPIDocument;
    prefix: string;
    error: Record<string, TSchema>;

    constructor(
        base: OpenAPIDocumentInput = {},
        opts: {
            prefix?: string;
            error?: Record<string, TSchema>;
        } = {}
    ) {
        this.error = opts.error ?? {};

        this.base = Object.assign(base, {
            openapi: '3.1.0',
            paths: base.paths ?? {},
            components: base.components ?? {},
            info: base.info ?? { title: 'OpenAPI', version: '1.0.0' }
        });

        this.prefix = opts.prefix || '';
    }

    push(
        parsed: {
            method: Doc.HttpMethods
            path: string;
        },
        schemas: RequestValidation<TSchema, TSchema, TSchema, TSchema>
    ): void {
        const path: Array<string> = [];

        for (let sec of parsed.path.split('/')) {
            // These chars are used literally and can't be part of a param name
            for (const lit of ['.', '-']) {
                const mini: Array<string> = [];
                for (const s of sec.split(lit)) {
                    if (s.startsWith(':')) mini.push(`{${s}}`);
                    else mini.push(s);
                }
                sec = mini.join(lit);
            }

            path.push(sec);
        }

        const pathstr = this.prefix + path.join('/');

        let operations: Record<string, unknown> | undefined = Object.hasOwn(this.base.paths, pathstr) ? this.base.paths[pathstr] : undefined;

        if (operations !== undefined && Boolean(operations[parsed.method])) throw new Error(`Duplicate Path: ${parsed.method}: ${parsed.path}`);

        if (schemas.private === true) return;

        if (operations === undefined) {
            operations = {};
            this.base.paths[pathstr] = operations;
        }

        const parameters: Array<Doc.ParameterObject> = [];

        const document: Doc.OperationObject = {
            summary: schemas.description || 'No Description',
            deprecated: schemas.deprecated,
            parameters,
            tags: [schemas.group || 'Default'],
            responses: {}
        };

        if (schemas.security) {
            document.security = schemas.security.map((requirement) => {
                const out: Doc.SecurityRequirementObject = {};
                for (const [name, scopes] of Object.entries(requirement)) {
                    if (scopes !== undefined) out[name] = scopes;
                }
                return out;
            });
        }

        for (const [name, param] of properties(schemas.params)) {
            parameters.push({
                in: 'path',
                name: `:${name}`,
                schema: param,
                required: true,
                description: param.description || 'No Description'
            });
        }

        const required: unknown = schemas.query?.required;

        for (const [name, query] of properties(schemas.query)) {
            const flag: unknown = Reflect.get(query, 'required');

            parameters.push({
                in: 'query',
                name,
                schema: query,
                required: flag === true || (Array.isArray(required) && required.includes(name)),
                description: query.description || 'No Description'
            });
        }

        const response: Doc.ResponseObject = {
            description: 'Successful Response'
        };

        if (schemas.res) {
            response.content = {
                'application/json': {
                    schema: schemas.res
                }
            };
        }

        document.responses['200'] = response;

        for (const code of Object.keys(this.error)) {
            document.responses[code] = {
                description: 'Error Response',
                content: {
                    'application/json': {
                        schema: this.error[code]
                    }
                }
            }
        }

        if (schemas.body) {
            const normalized = normalizeBody(schemas.body) ?? {};
            const content: Record<string, Doc.MediaTypeObject> = {};
            for (const ct of Object.keys(normalized)) {
                const entry = normalized[ct];
                const media: Doc.MediaTypeObject = {
                    schema: entry.schema === true ? {} : entry.schema
                };
                if (entry.example !== undefined) media.example = entry.example;
                if (entry.examples !== undefined) media.examples = entry.examples;
                content[ct] = media;
            }
            document.requestBody = {
                required: schemas.bodyRequired !== false,
                content
            };
        }

        operations[parsed.method] = document;
    }
}
