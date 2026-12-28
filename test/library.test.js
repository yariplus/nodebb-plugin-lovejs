'use strict';

const assert = require('assert');
const http = require('http');
const { describe, it, before, after } = require('node:test');

const plugin = require('../library');
const { start } = require('./server');

describe('library', () => {
	let site;
	before(async () => {
		site = await start();
	});
	after(() => site.server.close());

	it('makes all its changes to the bundled love.js', async () => {
		const runtime = await plugin._test.loadRuntime();
		plugin._test.patches.forEach(({ find, before = '', after = '', replace = before + find + after }) => {
			assert.ok(runtime.includes(replace), find);
		});
	});

	it('names the player build in the client config', () => {
		assert.match(site.config.lovejs.build, /^[0-9a-f]{12}$/);
	});

	it('serves the player sandboxed, and cacheable under its build', async () => {
		const res = await fetch(`${site.url}/lovejs/${site.config.lovejs.build}/player`);
		assert.strictEqual(res.status, 200);
		const policy = res.headers.get('content-security-policy').split('; ');
		const { host } = new URL(site.url);
		assert.deepStrictEqual(policy, [
			'sandbox allow-scripts allow-pointer-lock',
			"default-src 'none'",
			// Safari needs the forum's address, as it ignores 'self' here.
			`script-src 'self' http://${host} https://${host} 'wasm-unsafe-eval'`,
			"style-src 'unsafe-inline'",
			'img-src data:',
			"connect-src 'none'",
		]);
		assert.match(res.headers.get('cache-control'), /immutable/);
		assert.match(res.headers.get('content-type'), /^text\/html/);
		// Firefox needs this when the forum sends a Cross-Origin-Embedder-Policy.
		assert.strictEqual(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
		// The forum may not be framed, but it frames its own player.
		assert.strictEqual(res.headers.get('x-frame-options'), null);
	});

	it('keeps a made-up address out of the policy', async () => {
		const policy = await new Promise((resolve, reject) => {
			const headers = { host: 'a.example *; script-src *' };
			http.get(`${site.url}/lovejs/${site.config.lovejs.build}/player`, { headers }, (res) => {
				res.resume();
				resolve(res.headers['content-security-policy']);
			}).on('error', reject);
		});
		assert.ok(policy.includes("script-src 'self' 'wasm-unsafe-eval'"), policy);
		assert.ok(!policy.includes('*'), policy);
	});

	it('serves the runtime to the sandboxed frame', async () => {
		for (const [file, type] of [['love.js', /javascript/], ['love.wasm', /^application\/wasm$/], ['player.js', /javascript/]]) {
			// eslint-disable-next-line no-await-in-loop
			const res = await fetch(`${site.url}/lovejs/${site.config.lovejs.build}/${file}`);
			assert.strictEqual(res.status, 200, file);
			assert.strictEqual(res.headers.get('access-control-allow-origin'), '*', file);
			assert.match(res.headers.get('content-type'), type, file);
		}
	});

	it('does not let an old build be cached', async () => {
		const res = await fetch(`${site.url}/lovejs/000000000000/player.js`);
		assert.strictEqual(res.status, 200);
		assert.strictEqual(res.headers.get('cache-control'), 'no-cache');
	});

	it('returns 404 for anything else', async () => {
		const res = await fetch(`${site.url}/lovejs/${site.config.lovejs.build}/package.json`);
		assert.strictEqual(res.status, 404);
	});
});
