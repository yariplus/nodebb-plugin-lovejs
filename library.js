'use strict';

const fs = require('fs');
const path = require('path');

const playerDir = path.join(__dirname, 'public', 'player');
const runtimeDir = path.join(path.dirname(require.resolve('love.js/package.json')), 'src', 'compat');

// The player runs with these permissions and no others. It gets its own
// origin, so a game cannot read the forum's cookies, storage or pages.
const sandbox = 'allow-scripts allow-pointer-lock';

const files = {
	'player.js': path.join(playerDir, 'player.js'),
	'love.wasm': path.join(runtimeDir, 'love.wasm'),
};

// love.js keeps its file system private. The player needs it to read and
// restore save files, so serve a copy that also puts it on the Module object.
const fsMarker = 'Module["FS_createDataFile"]=FS.createDataFile;';

async function loadRuntime() {
	const source = await fs.promises.readFile(path.join(runtimeDir, 'love.js'), 'utf8');
	if (!source.includes(fsMarker)) {
		require.main.require('winston').warn('[lovejs] This love.js build is not the expected one. Games will run, but saves will not be kept.');
		return source;
	}
	return source.replaceAll(fsMarker, `Module["FS"]=FS;${fsMarker}`);
}

const plugin = module.exports;

plugin.onLoad = async function ({ router }) {
	const runtime = await loadRuntime();
	const shared = {
		'Access-Control-Allow-Origin': '*',
		'Cross-Origin-Resource-Policy': 'cross-origin',
		'Cache-Control': 'public, max-age=86400',
	};

	router.get('/lovejs/player', (req, res) => {
		res.set({
			'Content-Security-Policy': `sandbox ${sandbox}`,
			'Cache-Control': 'public, max-age=3600',
		});
		res.sendFile(path.join(playerDir, 'index.html'));
	});

	// The sandboxed player has no origin of its own, so the browser treats
	// these requests as cross-origin. The files are public, so allow that.
	router.get('/lovejs/love.js', (req, res) => {
		res.set(shared).type('application/javascript').send(runtime);
	});

	router.get('/lovejs/:file', (req, res, next) => {
		const file = Object.hasOwn(files, req.params.file) && files[req.params.file];
		if (!file) {
			return next();
		}
		res.set(shared);
		res.sendFile(file);
	});
};
