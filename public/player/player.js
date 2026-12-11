'use strict';

// Runs inside the sandboxed player frame. The forum page sends the bytes of
// the .love file in a message; this page starts love.js with them and tells
// the forum page how it went.
(function () {
	const canvas = document.getElementById('canvas');
	let started = false;
	let running = false;
	let failed = false;

	function tell(type, data) {
		window.parent.postMessage({ type: `lovejs:${type}`, ...data }, '*');
	}

	// Scale the canvas to fill the frame while keeping the game's shape.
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

	function start(bytes) {
		let savesReleased = false;
		const Module = {
			arguments: ['./game.love'],
			INITIAL_MEMORY: 64 * 1024 * 1024,
			canvas: canvas,
			print: console.log.bind(console),
			printErr: function (text) {
				console.error(text);
				// love.js keeps save files in IndexedDB and waits for it before
				// it starts the game. The sandbox denies IndexedDB, and love.js
				// then reports the error object here and waits forever. Let the
				// game start; saves then last only until the player is closed.
				if (typeof text !== 'string' && !savesReleased) {
					savesReleased = true;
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
		// SDL sometimes sets the canvas style itself; put the fit back.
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
		if (event.source !== window.parent || started) {
			return;
		}
		if (event.data && event.data.type === 'lovejs:game' && event.data.bytes instanceof ArrayBuffer) {
			started = true;
			start(event.data.bytes);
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
	// Keep the arrow keys and space from scrolling the frame.
	window.addEventListener('keydown', function (event) {
		if ([' ', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) {
			event.preventDefault();
		}
	});

	tell('ready');
}());
