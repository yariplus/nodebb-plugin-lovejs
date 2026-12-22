'use strict';

// Turns links to .love files in posts into a player. Nothing is downloaded
// until someone hits Play.
(function () {
	const sandbox = 'allow-scripts allow-pointer-lock';
	const keys = [
		'play', 'stop', 'fullscreen', 'exit-fullscreen', 'download', 'loading', 'loading-progress',
		'error.download', 'error.too-large', 'error.crash',
	];
	let strings;

	// Skip games bigger than this. The file sits in memory more than once
	// while the game starts up.
	const maxGameMB = 100;
	const maxGameBytes = maxGameMB * 1024 * 1024;

	// How long to keep listening after the player is gone, for any saves it
	// sent on the way out.
	const listenAfterStop = 2000;

	// Saves live in this page's IndexedDB, one record per user and game. The
	// sandboxed frame can't have its own storage.
	const maxSaveBytes = 32 * 1024 * 1024;
	const maxSaveFiles = 1000;

	// A game may change its saves every frame. Write each game's saves at most
	// this often, keeping only the newest copy in between.
	const saveInterval = 1000;

	// Never make the player taller than this share of the screen, whatever
	// window size the game asks for, so the page can still be scrolled past it.
	const maxStageHeight = '80vh';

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

	const savesWaiting = new Map();
	const saveTimers = new Map();
	const lastSaveWrite = new Map();

	function writeSavesNow(key) {
		clearTimeout(saveTimers.get(key));
		saveTimers.delete(key);
		if (!savesWaiting.has(key)) {
			return;
		}
		const files = savesWaiting.get(key);
		savesWaiting.delete(key);
		lastSaveWrite.set(key, Date.now());
		// IndexedDB runs these in order, so the newest write lands last.
		saveStore('readwrite', store => store.put(files, key));
	}

	function writeSaves(key, files) {
		savesWaiting.set(key, files);
		if (!saveTimers.has(key)) {
			const wait = Math.max(0, (lastSaveWrite.get(key) || 0) + saveInterval - Date.now());
			saveTimers.set(key, setTimeout(writeSavesNow, wait, key));
		}
	}

	// The query string is part of the key: some sites pick the file by it, and
	// two games must never share saves.
	function saveKey(src) {
		const url = new URL(src, window.location.href);
		return `${app.user.uid}:${url.origin}${url.pathname}${url.search}`;
	}

	async function loadSaves(src) {
		const key = saveKey(src);
		// Saves that are still waiting to be written are the newest.
		let files = savesWaiting.has(key) ? savesWaiting.get(key) : await saveStore('readonly', store => store.get(key));
		if (!files) {
			// 0.1.2 and older left the query string out of the key. Start from
			// those saves if this link has none of its own yet.
			const { search } = new URL(src, window.location.href);
			if (search) {
				const oldKey = key.slice(0, -search.length);
				files = await saveStore('readonly', store => store.get(oldKey));
			}
		}
		return Array.isArray(files) ? files : [];
	}

	// These come from the game, so validate them before storing.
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
		writeSaves(saveKey(src), clean);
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

	// iPhone Safari only does fullscreen for video, so fill the window there
	// instead.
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

	// Download the game with progress, bailing out as soon as it goes over the
	// size limit.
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

	// The player frame has no network, so we fetch the runtime for it. It's
	// cached after the first game.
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
		// Stop NodeBB's ajaxify from handling the click.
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

		// Ask the game to flush its saves and give them a moment to arrive
		// before tearing the player down.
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
			// The frame's origin is opaque, so allow every origin. Without the *,
			// Firefox doesn't grant these to anyone. No fullscreen: a game could
			// cover the whole screen and pass itself off as anything. Readers use
			// our Fullscreen button instead.
			frame.setAttribute('allow', 'autoplay *; gamepad *');
			frame.title = name;

			frame.src = `${playerBase()}/player`;
			stage.prepend(frame);
			stop.hidden = false;
			fullscreen.hidden = false;

			// Hold on to the frame's window. It doesn't change while loading and
			// still matches event.source after the frame is removed, which is
			// when the last saves come in.
			const current = frame;
			const win = frame.contentWindow;
			frameWindow = win;
			const live = function () {
				return frame === current && run === thisRun;
			};

			// The player never leaves its page. If the frame loads a second one,
			// the game sent it somewhere else, so stop it. Listening only after
			// the frame is in the page skips the blank page some browsers load
			// first.
			let loads = 0;
			frame.addEventListener('load', function () {
				loads += 1;
				if (loads > 1 && live()) {
					idle(strings['error.crash']);
				}
			});
			const onMessage = function (event) {
				if (event.source !== win || !event.data) {
					return;
				}
				const { data } = event;
				if (data.type === 'lovejs:saves') {
					storeSaves(src, data.files);
				} else if (!live()) {
					// Player is gone; ignore everything but saves.
				} else if (data.type === 'lovejs:ready' && bytes) {
					// Opaque origin, so there's no target origin to give but '*'.
					win.postMessage({ type: 'lovejs:game', bytes: bytes, wasm: wasm, saves: saves }, '*', [bytes, wasm]);
					bytes = null;
					wasm = null;
				} else if (data.type === 'lovejs:running') {
					// Only once, so the frame can't use us to pull focus back from
					// the rest of the page.
					if (!overlay.hidden) {
						overlay.hidden = true;
						current.focus();
					}
				} else if (data.type === 'lovejs:size') {
					const width = parseInt(data.width, 10);
					const height = parseInt(data.height, 10);
					if (width > 0 && height > 0) {
						// Keep the game's shape, but no wider than its window and no
						// taller than maxStageHeight.
						stage.style.aspectRatio = `${width} / ${height}`;
						stage.style.maxWidth = `min(${width}px, ${maxStageHeight} * ${width} / ${height})`;
					}
				} else if (data.type === 'lovejs:error') {
					idle(strings['error.crash']);
				}
			};
			window.addEventListener('message', onMessage);

			// Once the player is stopped or removed, wait a bit for the last
			// saves, then stop listening.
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
			// Write the last saves now rather than after saveInterval, in case
			// the reader closes the page next.
			writeSavesNow(saveKey(src));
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
		// The player's Download button is also a .love link. Skip links inside
		// a player or every scan would nest another one.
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

		// The last player added after each paragraph, so that several links in
		// one paragraph get their players in the same order.
		const lastAfter = new Map();
		links.forEach(function (link) {
			if (link.dataset.lovejs) {
				return;
			}
			link.dataset.lovejs = '1';
			const game = build(link);
			// Replace the link if it's alone in its paragraph, otherwise add
			// the player after the paragraph.
			const block = link.closest('p') || link;
			if (block !== link && block.textContent.trim() === link.textContent.trim() && block.children.length === 1) {
				block.replaceWith(game);
			} else {
				(lastAfter.get(block) || block).after(game);
				lastAfter.set(block, game);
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
