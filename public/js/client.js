'use strict';

// Turns links to .love files in posts into a player. Nothing is downloaded
// until the reader presses Play.
(function () {
	const sandbox = 'allow-scripts allow-pointer-lock';
	const keys = [
		'play', 'stop', 'fullscreen', 'exit-fullscreen', 'download', 'loading', 'loading-progress',
		'error.download', 'error.too-large', 'error.crash',
	];
	let strings;

	// Games larger than this are not downloaded. The whole file is held in
	// memory more than once while the game starts.
	const maxGameMB = 100;
	const maxGameBytes = maxGameMB * 1024 * 1024;

	// After the player goes away, keep listening this long for the save
	// files it sent on its way out.
	const listenAfterStop = 2000;

	// Save files are kept in this page's IndexedDB, one record per user and
	// game. The player frame cannot have storage of its own.
	const maxSaveBytes = 32 * 1024 * 1024;
	const maxSaveFiles = 1000;

	function saveStore(mode, run) {
		return new Promise(function (resolve) {
			let request;
			try {
				request = window.indexedDB.open('lovejs', 1);
			} catch (err) {
				return resolve();
			}
			request.onupgradeneeded = function () {
				request.result.createObjectStore('saves');
			};
			request.onerror = function () {
				resolve();
			};
			request.onsuccess = function () {
				const db = request.result;
				let result;
				try {
					const tx = db.transaction('saves', mode);
					const op = run(tx.objectStore('saves'));
					op.onsuccess = function () {
						result = op.result;
					};
					tx.oncomplete = function () {
						db.close();
						resolve(result);
					};
					tx.onerror = tx.onabort = function () {
						db.close();
						resolve();
					};
				} catch (err) {
					db.close();
					resolve();
				}
			};
		});
	}

	function saveKey(src) {
		const url = new URL(src, window.location.href);
		return `${app.user.uid}:${url.origin}${url.pathname}`;
	}

	async function loadSaves(src) {
		const files = await saveStore('readonly', store => store.get(saveKey(src)));
		return Array.isArray(files) ? files : [];
	}

	// The files come from the game, so check them before keeping them.
	function storeSaves(src, files) {
		if (!Array.isArray(files) || files.length > maxSaveFiles) {
			return;
		}
		let total = 0;
		const clean = [];
		for (const file of files) {
			if (!file || typeof file.path !== 'string' || file.path.length > 1024 || !(file.data instanceof ArrayBuffer)) {
				return;
			}
			total += file.data.byteLength;
			if (total > maxSaveBytes) {
				return;
			}
			clean.push({ path: file.path, data: file.data });
		}
		saveStore('readwrite', store => store.put(clean, saveKey(src)));
	}

	function isLoveFile(link) {
		try {
			const url = new URL(link.href, window.location.href);
			return /^https?:$/.test(url.protocol) && /\.love$/i.test(url.pathname);
		} catch (err) {
			return false;
		}
	}

	function element(tag, className, text) {
		const el = document.createElement(tag);
		if (className) {
			el.className = className;
		}
		if (text) {
			el.textContent = text;
		}
		return el;
	}

	function button(className, icon, label) {
		const el = element('button', `btn btn-sm ${className}`);
		el.type = 'button';
		el.append(element('i', `fa fa-fw ${icon}`), ` ${label}`);
		return el;
	}

	function setButton(el, icon, label) {
		el.replaceChildren(element('i', `fa fa-fw ${icon}`), ` ${label}`);
	}

	function format(text, value) {
		return String(text).replace('%1', value);
	}

	function fullscreenElement() {
		return document.fullscreenElement || document.webkitFullscreenElement || null;
	}

	// Safari on iPhone has no fullscreen for anything but video. There the
	// player fills the window instead.
	function canFullscreen() {
		return !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
	}

	function requestFullscreen(el) {
		const request = el.requestFullscreen || el.webkitRequestFullscreen;
		if (!request) {
			return Promise.reject(new Error('fullscreen is not supported'));
		}
		return Promise.resolve(request.call(el));
	}

	function exitFullscreen() {
		const exit = document.exitFullscreen || document.webkitExitFullscreen;
		if (exit && fullscreenElement()) {
			Promise.resolve(exit.call(document)).catch(function () {});
		}
	}

	// Download the game, reporting progress, and give up on files over the
	// size limit before holding them in memory.
	async function fetchGame(src, onProgress) {
		const res = await fetch(src, { credentials: 'same-origin' });
		if (!res.ok) {
			throw new Error(res.statusText);
		}
		const length = parseInt(res.headers.get('Content-Length'), 10) || 0;
		if (length > maxGameBytes) {
			throw new RangeError('too large');
		}
		if (!res.body || !res.body.getReader) {
			const bytes = await res.arrayBuffer();
			if (bytes.byteLength > maxGameBytes) {
				throw new RangeError('too large');
			}
			return bytes;
		}
		const reader = res.body.getReader();
		const chunks = [];
		let received = 0;
		for (;;) {
			// eslint-disable-next-line no-await-in-loop
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			received += value.byteLength;
			if (received > maxGameBytes) {
				reader.cancel().catch(function () {});
				throw new RangeError('too large');
			}
			chunks.push(value);
			if (length) {
				onProgress(Math.min(99, Math.floor((received / length) * 100)));
			}
		}
		const bytes = new Uint8Array(received);
		let offset = 0;
		chunks.forEach(function (chunk) {
			bytes.set(chunk, offset);
			offset += chunk.byteLength;
		});
		return bytes.buffer;
	}

	function playerBase() {
		const id = (config.lovejs && config.lovejs.build) || 'dev';
		return `${config.relative_path}/lovejs/${encodeURIComponent(id)}`;
	}

	// The player frame has no network, so fetch the runtime for it. The
	// browser keeps it in its cache after the first game.
	async function fetchRuntime() {
		const res = await fetch(`${playerBase()}/love.wasm`, { credentials: 'same-origin' });
		if (!res.ok) {
			throw new Error(res.statusText);
		}
		return res.arrayBuffer();
	}

	function build(link) {
		const src = link.href;
		const name = link.textContent.trim() || src.split('/').pop();

		const game = element('div', 'lovejs-game');
		const stage = element('div', 'lovejs-stage');
		const overlay = element('div', 'lovejs-overlay');
		const bar = element('div', 'lovejs-bar');
		const stop = button('btn-outline-secondary', 'fa-stop', strings.stop);
		const fullscreen = button('btn-outline-secondary', 'fa-expand', strings.fullscreen);
		const download = element('a', 'btn btn-sm btn-outline-secondary');
		download.href = src;
		download.download = '';
		download.append(element('i', 'fa fa-fw fa-download'), ` ${strings.download}`);
		// Keep NodeBB from treating the click as a link to a forum page.
		download.addEventListener('click', function (event) {
			event.stopPropagation();
		});

		bar.append(element('span', 'lovejs-name fw-semibold', name), stop, fullscreen, download);
		stage.append(overlay);
		game.append(stage, bar);

		let frame = null;
		let frameWindow = null;
		let maximised = false;
		let run = 0;

		function setMaximised(on) {
			maximised = on;
			game.classList.toggle('lovejs-maximised', on);
			if (on) {
				setButton(fullscreen, 'fa-compress', strings['exit-fullscreen']);
			} else {
				setButton(fullscreen, 'fa-expand', strings.fullscreen);
			}
		}

		function reset() {
			run += 1;
			if (fullscreenElement() === stage) {
				exitFullscreen();
			}
			if (maximised) {
				setMaximised(false);
			}
			if (frame) {
				frame.remove();
				frame = null;
				frameWindow = null;
			}
			stage.style.aspectRatio = '';
			stage.style.maxWidth = '';
			stop.hidden = true;
			fullscreen.hidden = true;
		}

		// Ask the running game to send its save files now, and wait a moment
		// for them before the player is taken away.
		function flush() {
			const win = frameWindow;
			if (!win) {
				return Promise.resolve();
			}
			return new Promise(function (resolve) {
				const timer = setTimeout(done, 1000);
				function done() {
					clearTimeout(timer);
					window.removeEventListener('message', onFlushed);
					resolve();
				}
				function onFlushed(event) {
					if (event.source === win && event.data && event.data.type === 'lovejs:flushed') {
						done();
					}
				}
				window.addEventListener('message', onFlushed);
				win.postMessage({ type: 'lovejs:flush' }, '*');
			});
		}

		function idle(message) {
			reset();
			const play = button('btn-primary', 'fa-play', strings.play);
			play.classList.remove('btn-sm');
			play.addEventListener('click', start);
			overlay.replaceChildren(play);
			if (message) {
				overlay.append(element('div', 'small', message));
			}
			overlay.hidden = false;
		}

		async function start() {
			const thisRun = run;
			const status = element('div', '', strings.loading);
			overlay.replaceChildren(status);

			let bytes;
			let wasm;
			let saves;
			try {
				saves = await loadSaves(src);
				[bytes, wasm] = await Promise.all([
					fetchGame(src, function (percent) {
						status.textContent = format(strings['loading-progress'], percent);
					}),
					fetchRuntime(),
				]);
			} catch (err) {
				if (run !== thisRun) {
					return;
				}
				if (err instanceof RangeError) {
					return idle(format(strings['error.too-large'], maxGameMB));
				}
				return idle(strings['error.download']);
			}
			if (!game.isConnected || run !== thisRun) {
				return;
			}

			frame = element('iframe');
			frame.setAttribute('sandbox', sandbox);
			// The frame has no origin of its own, so name every origin. Without
			// the star, Firefox gives these features to no one.
			frame.setAttribute('allow', 'fullscreen *; autoplay *; gamepad *');
			frame.title = name;

			frame.src = `${playerBase()}/player`;
			stage.prepend(frame);
			stop.hidden = false;
			fullscreen.hidden = false;

			// The frame's window object stays the same while it loads, and
			// can still be matched after the frame is removed, which is when
			// the last save files arrive.
			const current = frame;
			const win = frame.contentWindow;
			frameWindow = win;
			const live = function () {
				return frame === current && run === thisRun;
			};
			const onMessage = function (event) {
				if (event.source !== win || !event.data) {
					return;
				}
				const { data } = event;
				if (data.type === 'lovejs:saves') {
					storeSaves(src, data.files);
				} else if (!live()) {
					// Nothing else matters from a player that has gone.
				} else if (data.type === 'lovejs:ready' && bytes) {
					// The frame has no origin of its own, so no origin can be named here.
					win.postMessage({ type: 'lovejs:game', bytes: bytes, wasm: wasm, saves: saves }, '*', [bytes, wasm]);
					bytes = null;
					wasm = null;
				} else if (data.type === 'lovejs:running') {
					overlay.hidden = true;
					current.focus();
				} else if (data.type === 'lovejs:size') {
					const width = parseInt(data.width, 10);
					const height = parseInt(data.height, 10);
					if (width > 0 && height > 0) {
						stage.style.aspectRatio = `${width} / ${height}`;
						stage.style.maxWidth = `${width}px`;
					}
				} else if (data.type === 'lovejs:error') {
					idle(strings['error.crash']);
				}
			};
			window.addEventListener('message', onMessage);

			// Stop listening a little after this player is stopped or taken
			// off the page, once its last save files have had time to arrive.
			const watch = setInterval(function () {
				if (live() && game.isConnected) {
					return;
				}
				clearInterval(watch);
				setTimeout(function () {
					window.removeEventListener('message', onMessage);
				}, listenAfterStop);
			}, 1000);
		}

		stop.addEventListener('click', async function () {
			stop.disabled = true;
			try {
				await flush();
			} finally {
				stop.disabled = false;
			}
			idle();
		});
		fullscreen.addEventListener('click', function () {
			if (maximised) {
				setMaximised(false);
			} else if (canFullscreen()) {
				requestFullscreen(stage).catch(function () {
					setMaximised(true);
				});
			} else {
				setMaximised(true);
			}
			if (frame) {
				frame.focus();
			}
		});

		idle();
		return game;
	}

	async function scan() {
		// A player's own Download button is a link to a .love file too. Leave
		// links inside a player alone, or each scan would nest another player.
		const links = Array.from(document.querySelectorAll(
			'[component="post/content"] a[href], [component="composer"] .preview a[href]'
		)).filter(link => !link.dataset.lovejs && !link.closest('.lovejs-game') && isLoveFile(link));
		if (!links.length) {
			return;
		}

		if (!strings) {
			const translator = await app.require('translator');
			const values = await translator.translateKeys(keys.map(key => `[[lovejs:${key}]]`), config.userLang);
			strings = {};
			keys.forEach((key, i) => { strings[key] = values[i]; });
		}

		links.forEach(function (link) {
			if (link.dataset.lovejs) {
				return;
			}
			link.dataset.lovejs = '1';
			const game = build(link);
			// Put the player in place of a link that sits alone in its
			// paragraph, and after the paragraph otherwise.
			const block = link.closest('p') || link;
			if (block !== link && block.textContent.trim() === link.textContent.trim() && block.children.length === 1) {
				block.replaceWith(game);
			} else {
				block.after(game);
			}
		});
	}

	$(window).on([
		'action:ajaxify.end',
		'action:posts.loaded',
		'action:posts.edited',
		'action:composer.preview',
	].join(' '), function () {
		scan();
	});
}());
