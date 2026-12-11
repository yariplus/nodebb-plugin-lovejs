'use strict';

const path = require('path');

const playerDir = path.join(__dirname, 'public', 'player');
const runtimeDir = path.join(path.dirname(require.resolve('love.js/package.json')), 'src', 'compat');

// The player runs with these permissions and no others. It gets its own
// origin, so a game cannot read the forum's cookies, storage or pages.
const sandbox = 'allow-scripts allow-pointer-lock';

const files = {
	'player.js': path.join(playerDir, 'player.js'),
	'love.js': path.join(runtimeDir, 'love.js'),
	'love.wasm': path.join(runtimeDir, 'love.wasm'),
};

const plugin = module.exports;

plugin.onLoad = async function ({ router }) {
	router.get('/lovejs/player', (req, res) => {
		res.set({
			'Content-Security-Policy': `sandbox ${sandbox}`,
			'Cache-Control': 'public, max-age=3600',
		});
		res.sendFile(path.join(playerDir, 'index.html'));
	});

	// The sandboxed player has no origin of its own, so the browser treats
	// these requests as cross-origin. The files are public, so allow that.
	router.get('/lovejs/:file', (req, res, next) => {
		const file = Object.hasOwn(files, req.params.file) && files[req.params.file];
		if (!file) {
			return next();
		}
		res.set({
			'Access-Control-Allow-Origin': '*',
			'Cross-Origin-Resource-Policy': 'cross-origin',
			'Cache-Control': 'public, max-age=86400',
		});
		res.sendFile(file);
	});
};
