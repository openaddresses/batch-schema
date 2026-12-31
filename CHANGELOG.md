# CHANGELOG

## Emoji Cheatsheet
- :pencil2: doc updates
- :bug: when fixing a bug
- :rocket: when making general improvements
- :white_check_mark: when adding tests
- :arrow_up: when upgrading dependencies
- :tada: when adding new features

## Version History

### Pending Release

### v10.33.0 - 2026-12-31

- :tada: Add optional `lazy` to compile each validator on first use instead of at route registration, and `schema.compile()` to compile whatever is still deferred

### v10.32.0 - 2026-11-30

- :rocket: Remove unused `glob` dependency
- :arrow_up: Update `@types/body-parser` to 2.x and build with TypeScript 7
- :rocket: Replace ESLint with type-aware oxlint
- :bug: A query property is only documented as `required` when it sets `required: true` or is listed in the query schema's `required` array
- :bug: Type the `method` query parameter of `GET /schema` as the upper case HTTP methods - `schema.query()` accepts any string

### v10.31.0 - 2026-11-12

- :rocket: Errors thrown by a body parser or a route handler are returned as a batch-error JSON body instead of Express's default HTML error page - unexpected errors become a 500 `Internal Server Error` without their message or stack
- :rocket: Body parsers are applied per route instead of to the whole router, after the route's security handlers - an unauthorized request, or one to an unknown path, no longer has its body parsed. Routes added directly to `schema.router` must bring their own body parser
- :tada: Add optional `securityHandlers` to enforce the documented `security` - one handler per security scheme, evaluated before validation against the route's Security Requirements (its own or the document level one) with the satisfied principals typed on `res.locals.auth`
- :rocket: With `securityHandlers` set, a route naming an undocumented scheme, a scheme without a handler, or no `security` at all fails at registration
- :tada: Add optional `logging.format` to set the morgan format name, format string, or format function - defaults to `combined`

### v10.30.0 - 2026-10-28

- :tada: Enable the ajv `discriminator` keyword so a `oneOf` body with `discriminator: { propertyName }` validates only the matching branch. Without it `removeAdditional: 'all'` strips a body while evaluating the first `anyOf`/`oneOf` branch, so any later branch fails with spurious `required` errors

### v10.29.0 - 2026-10-21

- :rocket: Dep Updates

### v10.28.1 - 2026-08-26

- :rocket: Dep Updates

### v10.28.0 - 2026-08-26

- :tada: Add optional `security` route option which is emitted as the operation level OpenAPI Security Requirement array

### v10.27.0 - 2026-07-06

- :rocket: Only wrap `res.json` when a route has a response schema that requires validation — routes without one no longer pay any response-path overhead
- :rocket: Replace the `JSON.parse(JSON.stringify())` response clone with a single-pass JSON-semantics clone (~1.3-1.6x faster, no intermediate string allocation)
- :rocket: Skip the response clone entirely for non-200 responses (validation was already skipped)
- :bug: `Type.Any`/`Type.Unknown` response schemas were still compiled and validated on every request due to a broken `instanceof` check; now detected via the TypeBox `Kind` symbol and skipped
- :rocket: Precompute the body content-type matcher and supported-types error string at route registration instead of rebuilding them per request
- :rocket: Consolidate the five per-method route registration paths into a single shared implementation
- :rocket: Truncate response-validation error logging to 4KB
- :white_check_mark: Add response validation test suite

### v10.26.0

- :rocket: Allow non-json content-type

### v10.25.0

- :rocket: Add `deprecated` Boolean

### v10.24.1

- :bug: Restore per-route error message

### v10.24.0

- :rocket: Update to Typescript 6.0

### v10.23.2

- :rocket: Update GH Actions Release

### v10.23.1

- :rocket: Update GH Actions Release

### v10.23.0

- :rocket: Update Error Cause
- :arrow_up: Update Core Deps

### v10.22.0

- :rocket: Increase usefulness of schema error messages by including the schema path and the value that failed validation

### v10.21.0

- :rocket: Surface outgoing schema errors in the logs

### v10.20.0

- :arrow_up: Update Core Types

### v10.19.0

- :rocket: Allow passing through morgan options

### v10.18.0

- :rocket: Surface Path Types in OpenAPI Output

### v10.17.1

- :bug: Set Content-Type

### v10.17.0

- :rocket: Add the ability to specify Error Types

### v10.16.2

- :rocket: Add Security Array Type

### v10.16.1

- :bug: Add OpenAPI Version

### v10.16.0

- :rocket: Allow passing `openapi` options to `new Schema()`
- :arrow_up: Update Core Deps

### v10.15.1

- :arrow_up: Update Core Deps

### v10.15.0

- :bug: Force `req.query` to be writable

### v10.14.1

- :bug: Use new wildcard format for not_found

### v10.14.0

- :arrow_up: Update all core deps

### v10.13.0

- :arrow_up: Update all core deps
- :rocket: Include type defs in dependencies

### v10.12.1

- :bug: Fix upstream type issue with default export

### v10.12.0

- :arrow_up: Update all deps

### v10.11.0

- :arrow_up: Update all deps

### v10.10.0

- :arrow_up: Update all deps
- :rocket: Use @types/express@5 TS definitions

### v10.9.0

- :arrow_up: Update all deps

### v10.8.1

- :rocket: Add back Type.Any() for api.js

### v10.8.0

- :rocket: Ignore `Type.Any` or `Type.Unknown`

### v10.7.1

- :data: Don't validate API response body

### v10.7.0

- :data: Enfoce `res.json` with AJV

### v10.6.0

- :bug: Properties that are not defined in the Schema are always removed

### v10.5.0

- :bug: Switch to AJV for ability to cast

### v10.4.0

- :bug: Fix router verbs

### v10.3.0

- :rocket: Add Response Body Type

### v10.2.0

- :rocket: Remove skipLibCheck for further TS checking
- :rocket: Add a couple internal types that threw from calling lib

### v10.1.0

- :rocket: Add types to blueprint and take direct function

### v10.0.2

- :bug: Differentiate `main` and `types` in package.json

### v10.0.1

- :bug: Include dist files in npm bundle

### v10.0.0

- :rocket: Very rough support for Typescript based routes

### v9.4.0

- :rocket: Add support for `private` key which will hide endpoint in swagger

### v9.3.0

- :rocket: Coerce types on output

### v9.2.0

- :rocket: Use Defaults in response middleware

### v9.1.0

- :rocket: Only attempt to load js and ts files

### v9.0.0

- :rocket: Only JSON parse body if `body` of JSON Schema is set. If body is not set it is up to the caller to parse the body

### v8.1.1

- :bug: Fix loads call & add `Promise` to ESLint

### v8.1.0

- :rocket: Load imports faster by using an async call

### v8.0.0

- :data: Remove APIDoc support in favour of OpenAPI Route

### v7.6.1

- :bug: Explicit AJV strict: false

### v7.6.0

- :tada: Update Core Deps

### v7.5.0

- :tada: Add support for inline JSON Schemas

### v7.4.0

- :tada: Add experimental `blueprint()` function

### v7.3.0

- :arrow_up: `res.json` will automatically serialize Generic objects

### v7.2.0

- :tada: Preliminary support for automatically generated an APIDoc definitions file

### v7.1.0

- :bug: Only validate response on 200 status

### v7.0.0

- :rocket: Remove PublicError class to it's own package
- :rocket: `Schema` is now exposed as the default

### v6.0.0

- :rocket: Remove additional properties if they are not present in `res` and `additionalProperties: false` is set

### v5.1.0

- :rocket: Support `URL` in `Schema.load`

### v5.0.0

- :tada: Logging and body parsing enabled by default

### v4.4.0

- :rocket: Add ability to take a `URL` as a schemas directory

### v4.3.0

- :arrow_up: Update base deps
- :tada: Support casting query param arrays into `integer`, `number`, or `boolean`

### v4.2.0

- :arrow_up: Update base deps
- :tada: Add `load()` function for loading routes dir

### v4.1.0

- :bug: Ensure `default: false` is still applied
- :arrow_up: Update base deps

### v4.0.0

- :white_check_mark: Update schema validator to latest version (AJV 8)
- :rocket: Remove `got` in favour of `fetch`

### v3.1.3

- :rocket: Add automated releases

### v3.1.2

- :bug: Internal schema path

### v3.1.1

- :bug: Internal schema path

### v3.0.1

- :rocket: Add `.main` property to package.json

### v3.0.0

- :rocket: Update to ES Module System

### v2.4.0

- :tada: Add `schema.not_found()`

### v2.3.4

- :arrow_up: Update base deps

### v2.3.3

- :rocket: Name exports explicitly instead of returning object for ES module compat.

### v2.3.2

- :bug: Fix a status code error handling bug which would crash express
- :arrow_Up: Update Base Deps

### v2.3.1

- :arrow_up: Update Base Deps

### v2.3.0

- :rocket: Remove babel in favour of ESLint's new ECMA13 support

### v2.2.0

- :tada: Add support for errors with `status` set from external libraries (IE OpenAddresses/tilebase)

### v2.1.0

- :tada: Add more detailed schema error messages

### v2.0.0

- :tada: Add support for populating `default` keys in schema
- :arrow_up: General Dep Update

### v1.0.1

- :bug: Check for schema in library before looking for schema in calling project

### v1.0.0

- :rocket: Intial Release

