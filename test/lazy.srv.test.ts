import { describe, it, before, after } from 'node:test';
import assert from 'node:assert';
import express from 'express';
import { Type } from '@sinclair/typebox';
import Schema from '../index.js';

const invalid = Type.Unsafe<{ id: string }>({ type: 'not-a-type' });

const app = express();
const schema = new Schema(express.Router(), { logging: false, lazy: true });

app.use('/api', schema.router);

let server: ReturnType<typeof app.listen>;

describe('Lazy Validation', () => {
    before(async () => {
        await new Promise<void>((resolve) => {
            server = app.listen(2005, () => { resolve(); });
        });

        await schema.post('/lazy/:id', {
            params: Type.Object({
                id: Type.Integer()
            }),
            query: Type.Object({
                limit: Type.Integer({ default: 10 })
            }),
            body: Type.Object({
                name: Type.String()
            }),
            res: Type.Object({
                id: Type.Integer(),
                limit: Type.Integer(),
                name: Type.String()
            })
        }, async (req, res) => {
            res.json({
                id: req.params.id,
                limit: req.query.limit,
                name: req.body.name,
                extra: true
            } as { id: number; limit: number; name: string });
        });
    });

    after(() => {
        server.close();
    });

    it('validates and coerces once a route is first used', async () => {
        for (let i = 0; i < 2; i++) {
            const res = await fetch('http://localhost:2005/api/lazy/5', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: 'test' })
            });

            assert.strictEqual(res.status, 200);
            assert.deepStrictEqual(await res.json(), { id: 5, limit: 10, name: 'test' });
        }
    });

    it('reports validation errors', async () => {
        const res = await fetch('http://localhost:2005/api/lazy/abc?limit=x', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({})
        });

        assert.strictEqual(res.status, 400);

        const body = await res.json() as { messages: Array<{ type: string; errors: unknown[] }> };
        assert.deepStrictEqual(body.messages.map((m) => m.type), ['Params', 'Query', 'Body']);
        for (const message of body.messages) assert.ok(message.errors.length > 0);

        const ok = await fetch('http://localhost:2005/api/lazy/5', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'test' })
        });

        assert.strictEqual(ok.status, 200);
    });

    it('defers an uncompilable schema until compile() is called', async () => {
        await schema.get('/lazy-invalid/:id', {
            params: invalid
        }, async (_req, res) => {
            res.json({});
        });

        assert.throws(() => { schema.compile(); }, /GET \/lazy-invalid\/:id: Params: /);
    });

    it('responds 500 when an uncompilable schema is first used', async () => {
        const res = await fetch('http://localhost:2005/api/lazy-invalid/1');
        assert.strictEqual(res.status, 500);
    });

    it('compile() passes when every schema compiles', async () => {
        const valid = new Schema(express.Router(), { logging: false, lazy: true });

        await valid.get('/valid', {
            query: Type.Object({ limit: Type.Integer() }),
            res: Type.Object({ ok: Type.Boolean() })
        }, async (_req, res) => {
            res.json({ ok: true });
        });

        valid.compile();
        valid.compile();
    });

    it('fails at registration without the lazy option', async () => {
        const eager = new Schema(express.Router(), { logging: false });

        await assert.rejects(
            eager.get('/eager-invalid/:id', {
                params: invalid
            }, async (_req, res) => {
                res.json({});
            }),
            /Get: \/eager-invalid\/:id: /
        );

        eager.compile();
    });
});
