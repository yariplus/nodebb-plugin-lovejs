'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const playerDir = path.join(__dirname, 'public', 'player');
const runtimeDir = path.join(__dirname, 'vendor', 'love.js');

// Sandbox flags for the player. Without allow-same-origin it gets an opaque
// origin, so games can't touch the forum's cookies, storage or DOM.
const sandbox = 'allow-scripts allow-pointer-lock';

// LÖVE ships LuaSocket, and love.js maps it to WebSockets to any host, so a
// game could phone home with whatever the player types. The forum page hands
// the player the game and the runtime, so it doesn't need network at all:
// the player may only load its own two scripts and compile love.wasm.
// Images are data: URLs only, which love.js uses for custom mouse cursors.
// No 'unsafe-eval': love.js only uses eval for an error alert, which the
// sandbox blocks anyway, and a game that breaks the runtime's memory must
// not be able to reach it.
const playerPolicy = [
	`sandbox ${sandbox}`,
	"default-src 'none'",
	"script-src 'self' 'wasm-unsafe-eval'",
	"style-src 'unsafe-inline'",
	'img-src data:',
	"connect-src 'none'",
].join('; ');

// love.js doesn't expose FS. We need it to read and restore saves, so we
// patch our copy to put it on Module.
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

// Load the player files once and use a hash of their contents as the build
// id. Player URLs include it, so browsers can cache them forever and never
// mix files from two plugin versions.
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

	// /lovejs/<build>/<file>. index.html uses relative URLs, so everything it
	// loads comes from the same build.
	router.get('/lovejs/:build/:file', (req, res, next) => {
		const file = Object.hasOwn(files, req.params.file) && files[req.params.file];
		if (!file) {
			return next();
		}
		// Pages rendered before an upgrade may still ask for an old build.
		// Serve the current files but don't let them be cached under that URL.
		const current = req.params.build === build;
		res.set({
			'Content-Type': file.type,
			'Cache-Control': current ? 'public, max-age=31536000, immutable' : 'no-cache',
		});
		if (req.params.file === 'player') {
			res.set('Content-Security-Policy', playerPolicy);
		} else {
			// The sandboxed player has a null origin, so these requests are
			// cross-origin. The files are public anyway.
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
