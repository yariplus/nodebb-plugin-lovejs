'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const playerDir = path.join(__dirname, 'public', 'player');
const runtimeDir = path.join(__dirname, 'vendor', 'love.js');

// The player runs with these permissions and no others. It gets its own
// origin, so a game cannot read the forum's cookies, storage or pages.
const sandbox = 'allow-scripts allow-pointer-lock';

// Games can open network connections: LÖVE includes LuaSocket, which love.js
// turns into WebSockets to any host. A game could then send out what the
// reader types into it. The player needs no network, since the forum page
// sends it the game and the runtime, so it gets none.
const playerPolicy = `sandbox ${sandbox}; connect-src 'none'`;

// love.js keeps its file system private. The player needs it to read and
// restore save files, so serve a copy that also puts it on the Module object.
const fsMarker = 'Module["FS_createDataFile"]=FS.createDataFile;';

function warn(message) {
	try {
		require.main.require('winston').warn(message);
	} catch (err) {
		console.warn(message);
	}
}

async function loadRuntime() {
	const source = await fs.promises.readFile(path.join(runtimeDir, 'love.js'), 'utf8');
	if (!source.includes(fsMarker)) {
		warn('[lovejs] This love.js build is not the expected one. Games will run, but saves will not be kept.');
		return source;
	}
	return source.replaceAll(fsMarker, `Module["FS"]=FS;${fsMarker}`);
}

// Read every file the player is made of once, and name this set of files by
// a hash of their contents. The player's URLs carry the hash, so a browser
// never mixes files from two versions of the plugin, and can keep them as
// long as it likes.
async function loadFiles() {
	const runtime = await loadRuntime();
	const [html, player, wasm] = await Promise.all([
		fs.promises.readFile(path.join(playerDir, 'index.html')),
		fs.promises.readFile(path.join(playerDir, 'player.js')),
		fs.promises.readFile(path.join(runtimeDir, 'love.wasm')),
	]);
	const files = {
		'player': { type: 'text/html; charset=utf-8', body: html },
		'player.js': { type: 'application/javascript; charset=utf-8', body: player },
		'love.js': { type: 'application/javascript; charset=utf-8', body: Buffer.from(runtime) },
		'love.wasm': { type: 'application/wasm', body: wasm },
	};
	const hash = crypto.createHash('sha256');
	Object.keys(files).forEach((name) => {
		hash.update(name).update(files[name].body);
	});
	return { build: hash.digest('hex').slice(0, 12), files };
}

const plugin = module.exports;
let build = '';

plugin.onLoad = async function ({ router }) {
	const loaded = await loadFiles();
	const { files } = loaded;
	build = loaded.build;

	// /lovejs/<build>/<file>. index.html loads the other files by relative
	// URLs, so they all come from the same build.
	router.get('/lovejs/:build/:file', (req, res, next) => {
		const file = Object.hasOwn(files, req.params.file) && files[req.params.file];
		if (!file) {
			return next();
		}
		// A page built before an upgrade can still ask for an old build.
		// Serve the current files, but do not let them be kept under that URL.
		const current = req.params.build === build;
		res.set({
			'Content-Type': file.type,
			'Cache-Control': current ? 'public, max-age=31536000, immutable' : 'no-cache',
		});
		if (req.params.file === 'player') {
			res.set('Content-Security-Policy', playerPolicy);
		} else {
			// The sandboxed player has no origin of its own, so the browser
			// treats these requests as cross-origin. The files are public.
			res.set({
				'Access-Control-Allow-Origin': '*',
				'Cross-Origin-Resource-Policy': 'cross-origin',
			});
		}
		res.send(file.body);
	});
};

plugin.getConfig = async function (config) {
	config.lovejs = { build };
	return config;
};

plugin._test = { loadRuntime, fsMarker };
