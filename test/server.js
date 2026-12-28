'use strict';

// A stand-in for NodeBB: the plugin's routes, its client script, and a page
// with a post that links a game.
const fs = require('fs');
const path = require('path');
const express = require('express');

const plugin = require('../library');

const fixtures = path.join(__dirname, 'fixtures');

async function start() {
	const app = express();
	// As NodeBB does when its frame-ancestors setting is 'none'.
	app.use((req, res, next) => {
		res.set('X-Frame-Options', 'DENY');
		next();
	});
	const router = express.Router();
	app.use(router);
	await plugin.onLoad({ router });
	const config = await plugin.getConfig({ relative_path: '', userLang: 'en-GB' });

	// Requests to /outside/... stand for anything a game tries to load.
	const outside = [];
	app.use('/outside', (req, res) => {
		outside.push(req.originalUrl);
		res.send('');
	});

	app.get('/file.zip', (req, res) => res.attachment().send('file'));

	// A large game that arrives slowly. `slow.open` counts running downloads.
	const slow = { open: 0 };
	app.get('/slow.love', (req, res) => {
		slow.open += 1;
		res.set('Content-Length', 50 * 1024 * 1024);
		const timer = setInterval(() => res.write(Buffer.alloc(64 * 1024)), 20);
		res.on('close', () => {
			slow.open -= 1;
			clearInterval(timer);
		});
	});

	const strings = require('../public/language/en-GB/lovejs.json');
	app.get('/client.js', (req, res) => res.sendFile(path.join(__dirname, '../public/js/client.js')));
	// /game.love is the save game; /<name>.love is any other fixture.
	app.get('/:name.love', (req, res, next) => {
		const name = req.params.name === 'game' ? 'save-game' : req.params.name;
		const file = path.join(fixtures, `${name}.love`);
		if (!/^[\w-]+$/.test(name) || !fs.existsSync(file)) {
			return next();
		}
		res.sendFile(file);
	});
	app.get('/', (req, res) => {
		// ?game=<fixture name>, and optionally &query=<query string for its link>.
		// &pair=1 adds a post with two games in one paragraph, and &reply=1 a post
		// that NodeBB has scrolled to. &deleted=1 adds a deleted post.
		const name = /^[\w-]+$/.test(req.query.game || '') ? req.query.game : 'game';
		const query = /^[\w=&]+$/.test(req.query.query || '') ? `?${req.query.query}` : '';
		const game = `/${name}.love${query}`;
		res.send(`<!doctype html><html><body>
<script>
	window.config = ${JSON.stringify(config)};
	const strings = ${JSON.stringify(strings)};
	window.app = {
		user: { uid: 1 },
		require: async () => ({ translateKeys: async keys => keys.map(key => strings[key.slice(9, -2)]) }),
	};
	window.$ = target => ({
		on: (events, fn) => events.split(' ').forEach(name => target.addEventListener(name, event => fn(event, event.detail))),
	});
</script>
<script src="/client.js"></script>
<div component="post"><div component="post/content"><p><a href="${game}">Test game</a></p></div></div>
${req.query.pair ? '<div component="post/content"><p>Two games: <a href="/game.love">One</a> and <a href="/tall-game.love">Two</a></p></div>' : ''}
${req.query.deleted ? '<div component="post" class="deleted"><div component="post/content">This post is deleted!</div></div>' : ''}
${req.query.reply ? '<style>.lovejs-stage { height: 300px; }</style><div component="post" class="highlight" style="margin-bottom: 3000px">Reply</div>' : ''}
<script>window.dispatchEvent(new Event('action:ajaxify.end'));</script>
</body></html>`);
	});

	return new Promise((resolve) => {
		const server = app.listen(0, '127.0.0.1', () => {
			resolve({ server, config, outside, slow, url: `http://127.0.0.1:${server.address().port}` });
		});
	});
}

module.exports = { start };
