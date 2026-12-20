'use strict';

// Runs inside the sandboxed player frame. The forum page posts us the .love
// file and love.wasm, we start love.js with them and report back. No network
// in here.
(function () {
	const canvas = document.getElementById('canvas');
	let started = false;
	let running = false;
	let failed = false;
	let flushSaves = function () {};
	const saveRoot = '/home/web_user/love';

	function tell(type, data) {
		window.parent.postMessage({ type: `lovejs:${type}`, ...data }, '*');
	}

	// Scale the canvas to fit the frame, keeping the aspect ratio.
	function fit() {
		if (!canvas.width || !canvas.height) {
			return;
		}
		const scale = Math.min(window.innerWidth / canvas.width, window.innerHeight / canvas.height);
		const width = `${Math.floor(canvas.width * scale)}px`;
		const height = `${Math.floor(canvas.height * scale)}px`;
		if (canvas.style.width !== width || canvas.style.height !== height) {
			canvas.style.width = width;
			canvas.style.height = height;
		}
	}

	function fail(message) {
		if (!failed) {
			failed = true;
			tell('error', { message: String(message || '') });
		}
	}

	// love.js writes saves under this folder, in memory only. Restore the
	// earlier saves into it, and send the folder to the forum page whenever it
	// changes so the page can persist it.
	function watchSaves(FS, saves) {
		if (!FS) {
			return;
		}

		(Array.isArray(saves) ? saves : []).forEach(function (file) {
			try {
				const parts = String(file.path).split('/');
				if (parts.some(part => !part || part === '.' || part === '..')) {
					return;
				}
				const target = `${saveRoot}/${parts.join('/')}`;
				FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
				FS.writeFile(target, new Uint8Array(file.data));
			} catch (err) {
				console.error(err);
			}
		});

		function list() {
			const found = [];
			(function walk(dir) {
				FS.readdir(dir).forEach(function (name) {
					if (name === '.' || name === '..') {
						return;
					}
					const full = `${dir}/${name}`;
					const stat = FS.stat(full);
					if (FS.isDir(stat.mode)) {
						walk(full);
					} else {
						found.push({
							full: full,
							path: full.slice(saveRoot.length + 1),
							size: stat.size,
							mtime: stat.mtime.getTime(),
						});
					}
				});
			}(saveRoot));
			return found;
		}

		function signature(found) {
			return found.map(file => `${file.path}:${file.size}:${file.mtime}`).join('|');
		}

		let last;
		try {
			last = signature(list());
		} catch (err) {
			return console.error(err);
		}

		function check() {
			try {
				const found = list();
				const now = signature(found);
				if (now === last) {
					return;
				}
				last = now;
				const out = found.map(file => ({ path: file.path, data: FS.readFile(file.full).slice().buffer }));
				window.parent.postMessage({ type: 'lovejs:saves', files: out }, '*', out.map(file => file.data));
			} catch (err) {
				console.error(err);
			}
		}

		// Send saves shortly after the game writes, deletes or moves a file in
		// the save folder (debounced, since games often write several at
		// once), but at most once a second, since some games save every frame.
		// The timer below catches anything FS doesn't report.
		let pending = null;
		let lastCheck = 0;
		function changed(file) {
			if (pending || typeof file !== 'string' || !file.startsWith(`${saveRoot}/`)) {
				return;
			}
			pending = setTimeout(function () {
				pending = null;
				lastCheck = Date.now();
				check();
			}, Math.max(50, lastCheck + 1000 - Date.now()));
		}
		if (FS.trackingDelegate) {
			FS.trackingDelegate.onWriteToFile = changed;
			FS.trackingDelegate.onDeletePath = changed;
			FS.trackingDelegate.onMovePath = function (from, to) {
				changed(from);
				changed(to);
			};
		}

		flushSaves = function () {
			if (pending) {
				clearTimeout(pending);
				pending = null;
			}
			check();
		};

		setInterval(check, 2000);
		window.addEventListener('pagehide', check);
	}

	// love.js polls gamepads every frame. If the browser blocks them in this
	// frame it throws and kills the game, so report none instead.
	if (navigator.getGamepads) {
		const getGamepads = navigator.getGamepads.bind(navigator);
		let allowed = true;
		navigator.getGamepads = function () {
			if (allowed) {
				try {
					return getGamepads();
				} catch (err) {
					allowed = false;
				}
			}
			return [];
		};
	}

	function start(bytes, wasm, saves) {
		let savesReleased = false;
		const Module = {
			arguments: ['./game.love'],
			wasmBinary: wasm,
			INITIAL_MEMORY: 64 * 1024 * 1024,
			canvas: canvas,
			print: console.log.bind(console),
			printErr: function (text) {
				console.error(text);
				// love.js waits on IndexedDB before starting the game. The sandbox
				// blocks IndexedDB, so love.js prints the error here and hangs.
				// Restore the saves we were sent and start the game ourselves.
				if (typeof text !== 'string' && !savesReleased) {
					savesReleased = true;
					watchSaves(Module.FS, saves);
					Module.removeRunDependency('IDBFS_sync');
				}
			},
			preRun: [function () {
				Module.FS_createDataFile('/', 'game.love', new Uint8Array(bytes), true, true, true);
			}],
			setStatus: function (text) {
				if (!text && !running) {
					running = true;
					tell('running');
				}
			},
			onAbort: fail,
		};

		new MutationObserver(function () {
			fit();
			tell('size', { width: canvas.width, height: canvas.height });
		}).observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
		// SDL sometimes overwrites the canvas style, so reapply the fit.
		new MutationObserver(fit).observe(canvas, { attributes: true, attributeFilter: ['style'] });
		window.addEventListener('resize', fit);

		const script = document.createElement('script');
		script.src = 'love.js';
		script.onload = function () {
			window.Love(Module);
			window.focus();
		};
		script.onerror = function () {
			fail('love.js failed to load');
		};
		document.body.appendChild(script);
	}

	window.addEventListener('message', function (event) {
		if (event.source !== window.parent || !event.data) {
			return;
		}
		if (event.data.type === 'lovejs:flush') {
			flushSaves();
			tell('flushed');
			return;
		}
		if (started) {
			return;
		}
		const { data } = event;
		if (data.type === 'lovejs:game' && data.bytes instanceof ArrayBuffer && data.wasm instanceof ArrayBuffer) {
			started = true;
			start(data.bytes, data.wasm, data.saves);
		}
	});

	window.addEventListener('error', function (event) {
		fail(event.message);
	});
	window.addEventListener('unhandledrejection', function (event) {
		fail(event.reason);
	});

	canvas.addEventListener('contextmenu', function (event) {
		event.preventDefault();
	});
	window.addEventListener('click', function () {
		window.focus();
	});
	// Don't let arrow keys and space scroll the frame.
	window.addEventListener('keydown', function (event) {
		if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
			event.preventDefault();
		}
	});

	tell('ready');
}());
