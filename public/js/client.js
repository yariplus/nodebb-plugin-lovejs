'use strict';

// Turns links to .love files in posts into a player. Nothing is downloaded
// until the reader presses Play.
(function () {
	const sandbox = 'allow-scripts allow-pointer-lock';
	const keys = ['play', 'stop', 'fullscreen', 'download', 'loading', 'error.download', 'error.crash'];
	let strings;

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
		let onMessage = null;

		function reset() {
			if (onMessage) {
				window.removeEventListener('message', onMessage);
				onMessage = null;
			}
			if (frame) {
				frame.remove();
				frame = null;
			}
			stage.style.aspectRatio = '';
			stage.style.maxWidth = '';
			stop.hidden = true;
			fullscreen.hidden = true;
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
			overlay.replaceChildren(element('div', '', strings.loading));

			let bytes;
			let saves;
			try {
				saves = await loadSaves(src);
				const res = await fetch(src, { credentials: 'same-origin' });
				if (!res.ok) {
					throw new Error(res.statusText);
				}
				bytes = await res.arrayBuffer();
			} catch (err) {
				return idle(strings['error.download']);
			}
			if (!game.isConnected) {
				return;
			}

			frame = element('iframe');
			frame.setAttribute('sandbox', sandbox);
			// The frame has no origin of its own, so name every origin. Without
			// the star, Firefox gives these features to no one.
			frame.setAttribute('allow', 'fullscreen *; autoplay *; gamepad *');
			frame.title = name;

			const current = frame;
			onMessage = function (event) {
				if (!current.contentWindow || event.source !== current.contentWindow || !event.data) {
					return;
				}
				const data = event.data;
				if (data.type === 'lovejs:ready' && bytes) {
					// The frame has no origin of its own, so no origin can be named here.
					current.contentWindow.postMessage({ type: 'lovejs:game', bytes: bytes, saves: saves }, '*', [bytes]);
					bytes = null;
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
				} else if (data.type === 'lovejs:saves') {
					storeSaves(src, data.files);
				} else if (data.type === 'lovejs:error') {
					idle(strings['error.crash']);
				}
			};
			window.addEventListener('message', onMessage);

			frame.src = `${config.relative_path}/lovejs/player`;
			stage.prepend(frame);
			stop.hidden = false;
			fullscreen.hidden = false;
		}

		stop.addEventListener('click', function () {
			if (document.fullscreenElement === stage) {
				document.exitFullscreen();
			}
			idle();
		});
		fullscreen.addEventListener('click', function () {
			if (stage.requestFullscreen) {
				stage.requestFullscreen();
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
