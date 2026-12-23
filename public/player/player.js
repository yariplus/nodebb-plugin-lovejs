'use strict';

// Runs inside the sandboxed player frame. The forum page posts us the .love
// file and love.wasm, we start love.js with them and report back. No network
// in here.
(function () {
	const canvas = document.getElementById('canvas');
	let started = false;
	let running = false;
	let Module = null;
	let finished = false;
	let flushSaves = function () {};
	const saveRoot = '/home/web_user/love';

	function tell(type, data) {
		window.parent.postMessage({ type: `lovejs:${type}`, ...data }, '*');
	}

	// The size of the game's window. On a high-density screen a game can ask
	// for a canvas with more pixels than that, and SDL then sets the window's
	// size as the canvas's style.
	const gameWindow = { width: 0, height: 0 };
	let resized = false;
	function measure() {
		if (resized) {
			resized = false;
			gameWindow.width = parseFloat(canvas.style.width) || canvas.width;
			gameWindow.height = parseFloat(canvas.style.height) || canvas.height;
		}
	}

	// The game's window before it went fullscreen.
	let windowed = null;
	let leaveFullscreen = null;

	// SDL compares the canvas's size on the page with the size it asked for. If
	// they differ, it takes the page's size for the game's window instead. Our
	// scaling must not count, so drop it when the game sets a new size. fit()
	// puts it back right after.
	['width', 'height'].forEach(function (name) {
		const { get, set } = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, name);
		Object.defineProperty(canvas, name, {
			get: function () {
				return get.call(canvas);
			},
			set: function (value) {
				set.call(canvas, value);
				canvas.style.width = '';
				canvas.style.height = '';
				resized = true;
				if (!value) {
					// The game's window is gone. The next one starts afresh.
					clearTimeout(leaveFullscreen);
					windowed = null;
				}
			},
		});
	});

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
		if (!finished) {
			finished = true;
			flushSaves();
			tell('error', { message: String(message || '') });
		}
	}

	let graphicsLost = false;

	// The game ended by itself, with love.event.quit() for example. Wait until
	// LÖVE has closed its files, then send the last saves.
	function quit() {
		setTimeout(function () {
			if (!canvas.getContext('webgl') && !canvas.getContext('webgl2')) {
				// LÖVE also just ends if it can't draw at all.
				fail('WebGL is not available');
			}
			if (graphicsLost) {
				fail('The browser took the graphics away');
			}
			if (!finished) {
				finished = true;
				flushSaves();
				tell('quit');
			}
		});
	}

	// love.js takes this event as a request to quit. It also fires when the
	// reader only downloads a file, or decides to stay on the page after all,
	// so the game must not see it unless we send it ourselves.
	let stopping = false;
	window.addEventListener('beforeunload', function (event) {
		if (!stopping) {
			event.stopImmediatePropagation();
		}
	}, true);

	// The reader pressed Stop. Ask the game to quit, as closing its window
	// would, since many games save in love.quit().
	function stop() {
		flushSaves();
		if (!running) {
			tell('quit');
		} else if (!stopping) {
			stopping = true;
			// Browsers draw no frames for a player that is scrolled out of
			// view, so run the game's loop from a timer from now on.
			window.requestAnimationFrame = callback => setTimeout(callback, 16);
			Module.pauseMainLoop();
			Module.resumeMainLoop();
			window.dispatchEvent(new Event('beforeunload'));
		}
	}

	function setWindowSize(width, height, density) {
		canvas.width = Math.floor(width * density);
		canvas.height = Math.floor(height * density);
		canvas.style.width = `${width}px`;
		canvas.style.height = `${height}px`;
	}

	// The game asked to enter or leave fullscreen. It can't have the screen, so
	// give it a window the size of the screen, scaled down like any other.
	// resolution is 1 for a normal window, 2 for one that uses every pixel of a
	// high-density screen, and 0 for "exclusive" fullscreen, where SDL keeps the
	// big window afterwards. sizeChanged makes SDL read the window's size again.
	function fullscreen(on, resolution, sizeChanged) {
		clearTimeout(leaveFullscreen);
		const density = mode => (mode === 2 ? window.devicePixelRatio : 1);
		if (on) {
			measure();
			windowed = { ...gameWindow, ...windowed, resolution: resolution, sizeChanged: sizeChanged };
			setWindowSize(window.screen.width, window.screen.height, resolution ?
				density(resolution) :
				canvas.width / gameWindow.width);
		} else if (windowed && windowed.resolution) {
			// SDL is still busy leaving, so wait until it's done.
			leaveFullscreen = setTimeout(function () {
				const before = windowed;
				windowed = null;
				setWindowSize(before.width, before.height, density(before.resolution));
				before.sizeChanged();
			});
		}
		return 0;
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
				const isFolder = String(file.path).endsWith('/');
				const parts = String(file.path).replace(/\/$/, '').split('/');
				if (parts.some(part => !part || part === '.' || part === '..')) {
					return;
				}
				const target = `${saveRoot}/${parts.join('/')}`;
				if (isFolder) {
					FS.mkdirTree(target);
					return;
				}
				FS.mkdirTree(target.slice(0, target.lastIndexOf('/')));
				FS.writeFile(target, new Uint8Array(file.data));
				if (file.mtime) {
					FS.utime(target, file.mtime, file.mtime);
				}
			} catch (err) {
				console.error(err);
			}
		});

		// All files, and the folders that have none. A game may count on a folder
		// it made earlier. Their paths end in a slash.
		function list() {
			const found = [];
			(function walk(dir) {
				const names = FS.readdir(dir).filter(name => name !== '.' && name !== '..');
				if (!names.length && dir !== saveRoot) {
					found.push({ full: null, path: `${dir.slice(saveRoot.length + 1)}/`, size: 0, mtime: 0 });
				}
				names.forEach(function (name) {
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
				const out = found.map(file => ({
					path: file.path,
					mtime: file.mtime,
					data: file.full ? FS.readFile(file.full).slice().buffer : new ArrayBuffer(0),
				}));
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

	// Browsers may keep the sound off until the reader clicks, taps or presses a
	// key in the game. Phones also turn it off for a call or another app, and
	// Safari then wants the same again.
	const audioContexts = [];
	function resumeAudio() {
		audioContexts.forEach(function (context) {
			if (context.state !== 'running' && context.state !== 'closed') {
				context.resume().catch(function () {});
			}
		});
	}
	['keydown', 'mousedown', 'mouseup', 'touchstart', 'touchend'].forEach(function (type) {
		window.addEventListener(type, resumeAudio, true);
	});

	function start(bytes, wasm, saves) {
		let savesReleased = false;

		// SDL reads the screen's size once and never again, so make sure that we
		// keep seeing the same.
		['width', 'height'].forEach(function (name) {
			Object.defineProperty(window.screen, name, { value: window.screen[name] });
		});

		Module = {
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
			onQuit: quit,
			onFullscreen: fullscreen,
			onAudioContext: context => audioContexts.push(context),
		};

		new MutationObserver(function () {
			measure();
			fit();
			tell('size', gameWindow);
		}).observe(canvas, { attributes: true, attributeFilter: ['width', 'height'] });
		// SDL sometimes overwrites the canvas style, so reapply the fit.
		new MutationObserver(fit).observe(canvas, { attributes: true, attributeFilter: ['style'] });
		window.addEventListener('resize', fit);

		const script = document.createElement('script');
		script.src = 'love.js';
		script.onload = function () {
			window.Love(Module);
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
		if (event.data.type === 'lovejs:stop') {
			stop();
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
	// Once the game runs, its own errors arrive above. A rejected promise is only
	// the browser saying no to something, such as locking the mouse again right
	// after the reader pressed Escape, and the game carries on without it.
	window.addEventListener('unhandledrejection', function (event) {
		if (!running) {
			fail(event.reason);
		}
	});

	// Keep getting the mouse's events while a button is down, or the game never
	// hears that it was released outside the player.
	canvas.addEventListener('pointerdown', function (event) {
		if (event.pointerType === 'mouse') {
			try {
				canvas.setPointerCapture(event.pointerId);
			} catch (err) {
				// The mouse is locked to the game, which does the same.
			}
		}
	});
	// SDL takes the place of a click from the mouse's last move. That's wrong if
	// the game appeared, scrolled or changed size under a mouse that stood still
	// since, so report the place again. SDL ignores it if nothing changed.
	window.addEventListener('mousedown', function (event) {
		// A right click must give the game the keyboard too.
		window.focus();
		canvas.dispatchEvent(new MouseEvent('mousemove', {
			bubbles: true,
			clientX: event.clientX,
			clientY: event.clientY,
			screenX: event.screenX,
			screenY: event.screenY,
			buttons: event.buttons,
		}));
	}, true);
	// The browser took the graphics away, after a driver problem or because too
	// many games are running. The picture would stay black, so end the game.
	canvas.addEventListener('webglcontextlost', function () {
		graphicsLost = true;
		stop();
		// Some games don't let themselves be stopped.
		setTimeout(quit, 3000);
	});
	canvas.addEventListener('contextmenu', function (event) {
		event.preventDefault();
	});
	window.addEventListener('click', function () {
		window.focus();
	});
	// Don't let these keys scroll the forum page. SDL does the same for space,
	// but later: stopping it here would keep it out of love.textinput.
	const scrollKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End'];
	window.addEventListener('keydown', function (event) {
		if (scrollKeys.includes(event.key)) {
			event.preventDefault();
		}
	});

	tell('ready');
}());
