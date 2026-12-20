'use strict';

// A stand-in for NodeBB: the plugin's routes, its client script, and a page
// with a post that links a game.
const path = require('path');
const express = require('express');

const plugin = require('../library');

async function start() {
	const app = express();
	const router = express.Router();
	app.use(router);
	await plugin.onLoad({ router });
	const config = await plugin.getConfig({ relative_path: '', userLang: 'en-GB' });

	const strings = require('../public/language/en-GB/lovejs.json');
	app.get('/client.js', (req, res) => res.sendFile(path.join(__dirname, '../public/js/client.js')));
	app.get('/game.love', (req, res) => res.sendFile(path.join(__dirname, 'fixtures/save-game.love')));
	app.get('/network-game.love', (req, res) => res.sendFile(path.join(__dirname, 'fixtures/network-game.love')));
	app.get('/', (req, res) => {
		const game = req.query.game === 'network' ? '/network-game.love' : '/game.love';
		res.send(`<!doctype html><html><body>
<script>
	window.config = ${JSON.stringify(config)};
	const strings = ${JSON.stringify(strings)};
	window.app = {
		user: { uid: 1 },
		require: async () => ({ translateKeys: async keys => keys.map(key => strings[key.slice(9, -2)]) }),
	};
	window.$ = target => ({
		on: (events, fn) => events.split(' ').forEach(name => target.addEventListener(name, fn)),
	});
</script>
<script src="/client.js"></script>
<div component="post/content"><p><a href="${game}">Test game</a></p></div>
<script>window.dispatchEvent(new Event('action:ajaxify.end'));</script>
</body></html>`);
	});

	return new Promise((resolve) => {
		const server = app.listen(0, '127.0.0.1', () => {
			resolve({ server, config, url: `http://127.0.0.1:${server.address().port}` });
		});
	});
}

module.exports = { start };
