'use strict';

// Runs real games in Chromium, and one in Firefox and in WebKit (Safari's
// engine). Set CHROMIUM_PATH to use a different Chromium than the one Playwright
// installed.
const assert = require('assert');
const fs = require('fs');
const { describe, it, before, after } = require('node:test');
const { chromium, firefox, webkit } = require('playwright');

const { start } = require('./server');

function readSave(page) {
	return page.evaluate(() => new Promise((resolve) => {
		const open = indexedDB.open('lovejs', 1);
		open.onsuccess = () => {
			const get = open.result.transaction('saves').objectStore('saves').getAll();
			get.onsuccess = () => {
				const files = get.result[0] || [];
				const save = files.find(file => file.path.endsWith('/save.txt'));
				resolve(save ? new TextDecoder().decode(save.data) : null);
			};
		};
	}));
}

// Collects what a test game prints after the given word.
function watch(page, word) {
	const lines = [];
	page.on('console', (message) => {
		if (message.text().startsWith(`${word} `)) {
			lines.push(message.text().slice(word.length + 1));
		}
	});
	return lines;
}

function canvasSize(page) {
	return page.frameLocator('iframe').locator('canvas').evaluate(canvas => `${canvas.width}x${canvas.height}`);
}

async function until(check, message) {
	const end = Date.now() + 5000;
	// eslint-disable-next-line no-await-in-loop
	while (!await check()) {
		assert.ok(Date.now() < end, message);
		// eslint-disable-next-line no-await-in-loop
		await new Promise((resolve) => { setTimeout(resolve, 50); });
	}
}

async function play(page) {
	await page.click('.lovejs-overlay button');
	// There is a button again if the game didn't start.
	await page.waitForFunction(() => {
		const overlay = document.querySelector('.lovejs-overlay');
		return overlay.hidden || overlay.querySelector('button');
	}, null, { timeout: 30000 });
	const overlay = page.locator('.lovejs-overlay').first();
	assert.ok(await overlay.isHidden(), await overlay.innerText());
}

describe('player', () => {
	let site;
	let browser;
	before(async () => {
		site = await start();
		browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
	});
	after(async () => {
		await browser.close();
		site.server.close();
	});

	it('runs a game and keeps a save made just before Stop', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		await play(page);
		await page.frameLocator('iframe').locator('canvas').click();
		await page.keyboard.press('x');
		await page.click('.lovejs-bar button:has-text("Stop")');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")');
		assert.strictEqual(await readSave(page), 'second');

		// The save should be restored on the next start.
		await play(page);
		await page.waitForFunction(() => new Promise((resolve) => {
			const open = indexedDB.open('lovejs', 1);
			open.onsuccess = () => {
				const get = open.result.transaction('saves').objectStore('saves').getAll();
				get.onsuccess = () => {
					const file = (get.result[0] || []).find(f => f.path.endsWith('/save.txt'));
					resolve(!!file && new TextDecoder().decode(file.data) === 'restored:second');
				};
			};
		}), null, { timeout: 5000 });
		await page.close();
	});

	// The browsers differ in what they let the sandboxed player do. The Test
	// workflow must have them all.
	[firefox, webkit].forEach((type) => {
		const missing = !process.env.ALL_BROWSERS && !fs.existsSync(type.executablePath());
		it(`runs a game in ${type.name()}`, { skip: missing && 'not installed' }, async () => {
			const other = await type.launch({ firefoxUserPrefs: { 'webgl.force-enabled': true } });
			try {
				const page = await other.newPage();
				await page.goto(site.url);
				await play(page);
				await page.frameLocator('iframe').locator('canvas').click();
				await page.keyboard.press('x');
				await page.click('.lovejs-bar button:has-text("Stop")');
				await page.waitForSelector('.lovejs-overlay button:has-text("Play")');
				assert.strictEqual(await readSave(page), 'second');
			} finally {
				await other.close();
			}
		});
	});

	it('fills the window when the browser has no fullscreen', async () => {
		const page = await browser.newPage();
		await page.addInitScript(() => {
			// As in Safari on iPhone.
			for (const name of ['fullscreenEnabled', 'webkitFullscreenEnabled']) {
				Object.defineProperty(Document.prototype, name, { get: () => false });
			}
			delete Element.prototype.requestFullscreen;
			delete Element.prototype.webkitRequestFullscreen;
		});
		await page.goto(site.url);
		await play(page);
		await page.click('.lovejs-bar button:has-text("Fullscreen")');
		assert.ok(await page.locator('.lovejs-game.lovejs-maximised').count());
		await page.click('.lovejs-bar button:has-text("Exit fullscreen")');
		assert.strictEqual(await page.locator('.lovejs-game.lovejs-maximised').count(), 0);
		await page.close();
	});

	it('blocks network access from games', async () => {
		const page = await browser.newPage();
		const sockets = [];
		const blocked = [];
		page.on('websocket', socket => sockets.push(socket.url()));
		page.on('console', (message) => {
			if (message.text().includes('connect-src')) {
				blocked.push(message.text());
			}
		});
		await page.goto(`${site.url}/?game=network-game`);
		await play(page);
		await page.waitForTimeout(1000);
		assert.deepStrictEqual(sockets, []);
		assert.ok(blocked.length, 'the connection should be blocked by the player\'s policy');
		await page.close();
	});

	it('lets the player load nothing else', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		await play(page);
		const frame = page.frames().find(f => f !== page.mainFrame());
		// Run from a timer: code run by the test itself skips the page's policy.
		const evalResult = await frame.evaluate(() => new Promise((resolve) => {
			setTimeout(() => {
				new Image().src = '/outside/image';
				const style = document.createElement('link');
				style.rel = 'stylesheet';
				style.href = '/outside/style';
				document.head.append(style);
				new Audio('/outside/audio').load();
				const child = document.createElement('iframe');
				child.src = '/outside/frame';
				document.body.append(child);
				try {
					eval('1');
					resolve('allowed');
				} catch (err) {
					resolve('blocked');
				}
			});
		}));
		await page.waitForTimeout(500);
		assert.strictEqual(evalResult, 'blocked');
		assert.deepStrictEqual(site.outside, []);
		await page.close();
	});

	it('stops a game whose frame goes to another page', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		await play(page);
		const frame = page.frames().find(f => f !== page.mainFrame());
		await frame.evaluate(() => setTimeout(() => {
			window.location.href = '/outside/page';
		}));
		await page.waitForSelector('.lovejs-overlay:has-text("The game stopped with an error.")');
		assert.strictEqual(await page.locator('.lovejs-stage iframe').count(), 0);
		site.outside.length = 0;
		await page.close();
	});

	it('does not let a game make itself fullscreen', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?game=fullscreen-game`);
		await play(page);
		const canvas = page.frameLocator('iframe').locator('canvas');
		for (let i = 0; i < 3; i += 1) {
			// eslint-disable-next-line no-await-in-loop
			await canvas.click();
			// eslint-disable-next-line no-await-in-loop
			await page.waitForTimeout(300);
		}
		assert.strictEqual(await page.evaluate(() => document.fullscreenElement), null);

		// Our own button still works.
		await page.click('.lovejs-bar button:has-text("Fullscreen")');
		await page.waitForFunction(() => document.fullscreenElement === document.querySelector('.lovejs-stage'));
		await page.close();
	});

	it('keeps a very tall game within the screen', async () => {
		const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
		await page.goto(`${site.url}/?game=tall-game`);
		await play(page);
		await page.waitForFunction(() => document.querySelector('.lovejs-stage').style.aspectRatio);
		const box = await page.locator('.lovejs-stage').boundingBox();
		assert.ok(box.height <= (800 * 0.8) + 1, `player is ${box.height}px tall`);
		assert.ok(Math.abs((box.width / box.height) - (200 / 8000)) < 0.01, 'player keeps the game\'s shape');
		await page.close();
	});

	it('writes saves from a game that saves every frame about once a second', async () => {
		const page = await browser.newPage();
		await page.addInitScript(() => {
			window.saveWrites = 0;
			const { put } = IDBObjectStore.prototype;
			IDBObjectStore.prototype.put = function (...args) {
				window.saveWrites += 1;
				return put.apply(this, args);
			};
		});
		await page.goto(`${site.url}/?game=busy-save-game`);
		await play(page);
		const before = await page.evaluate(() => window.saveWrites);
		await page.waitForTimeout(3000);
		const writes = await page.evaluate(() => window.saveWrites) - before;
		assert.ok(writes >= 1 && writes <= 4, `${writes} writes in 3 seconds`);
		await page.close();
	});

	it('keeps saves apart for links that differ only in the query string', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?game=game&query=copy=2`);
		await play(page);
		await page.click('.lovejs-bar button:has-text("Stop")');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")');
		const keys = await page.evaluate(() => new Promise((resolve) => {
			const open = indexedDB.open('lovejs', 1);
			open.onsuccess = () => {
				const get = open.result.transaction('saves').objectStore('saves').getAllKeys();
				get.onsuccess = () => resolve(get.result);
			};
		}));
		assert.deepStrictEqual(keys, [`1:${site.url}/game.love?copy=2`]);
		await page.close();
	});

	it('keeps saves that 0.1.2 stored without the query string', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?game=game&query=copy=2`);
		const oldKey = `1:${site.url}/game.love`;
		await page.evaluate(key => new Promise((resolve) => {
			const open = indexedDB.open('lovejs', 1);
			open.onupgradeneeded = () => open.result.createObjectStore('saves');
			open.onsuccess = () => {
				const tx = open.result.transaction('saves', 'readwrite');
				tx.objectStore('saves').put([
					{ path: 'lovejs-test/save.txt', data: new TextEncoder().encode('old').buffer },
				], key);
				tx.oncomplete = () => {
					open.result.close();
					resolve();
				};
			};
		}), oldKey);
		await play(page);
		await page.click('.lovejs-bar button:has-text("Stop")');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")');
		const saves = await page.evaluate(() => new Promise((resolve) => {
			const open = indexedDB.open('lovejs', 1);
			open.onsuccess = () => {
				const store = open.result.transaction('saves').objectStore('saves');
				const keys = store.getAllKeys();
				const get = store.getAll();
				get.onsuccess = () => resolve(Object.fromEntries(keys.result.map((key, i) => [
					key, new TextDecoder().decode(get.result[i][0].data),
				])));
			};
		}));
		assert.deepStrictEqual(saves, { [oldKey]: 'old', [`${oldKey}?copy=2`]: 'restored:old' });
		await page.close();
	});

	it('shows the players for one paragraph in the order of its links', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?pair=1`);
		await page.waitForSelector('.lovejs-game');
		assert.deepStrictEqual(await page.locator('.lovejs-name').allTextContents(), ['Test game', 'One', 'Two']);
		await page.close();
	});

	it('goes back to Play when a game quits, and keeps its last save', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?game=quit-game`);
		await play(page);
		await page.frameLocator('iframe').locator('canvas').click();
		await page.keyboard.press('q');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")');
		assert.strictEqual((await page.locator('.lovejs-overlay').innerText()).trim(), 'Play');
		assert.strictEqual(await readSave(page), 'quit');
		await play(page);
		await page.close();
	});

	it('lets a game save in love.quit when the reader presses Stop', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?game=quit-game`);
		await play(page);
		await page.click('.lovejs-bar button:has-text("Stop")');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")');
		assert.strictEqual(await readSave(page), 'quit');
		await page.close();
	});

	it('lets a game save on Stop when only the buttons are in view', async () => {
		const page = await browser.newPage({ viewport: { width: 1000, height: 400 } });
		await page.goto(`${site.url}/?game=quit-game`);
		await play(page);
		await page.evaluate(() => {
			document.body.style.height = '3000px';
			window.scrollTo(0, document.querySelector('.lovejs-stage').getBoundingClientRect().bottom + window.scrollY);
		});
		// Give the browser time to stop drawing the player.
		await page.waitForTimeout(500);
		await page.click('.lovejs-bar button:has-text("Stop")');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")', { state: 'attached' });
		assert.strictEqual(await readSave(page), 'quit');
		await page.close();
	});

	it('keeps saves, empty folders and dates when a game crashes', async () => {
		const page = await browser.newPage();
		const left = watch(page, 'left');
		await page.goto(`${site.url}/?game=crash-game`);
		await play(page);
		await page.frameLocator('iframe').locator('canvas').click();
		await page.keyboard.press('x');
		await page.waitForSelector('.lovejs-overlay:has-text("The game stopped with an error.")');
		await until(async () => await readSave(page) === 'before the crash', 'the save should be kept');
		await page.waitForTimeout(2100);
		await play(page);
		await until(() => left.length === 2, 'the game should start again');
		assert.strictEqual(left[0], 'false none');
		assert.match(left[1], /^true [2-9]$/);
		await page.close();
	});

	it('passes on typing and the wheel as LÖVE expects, and follows a dragged mouse', async () => {
		const page = await browser.newPage();
		const input = watch(page, 'input');
		await page.goto(`${site.url}/?game=input-game`);
		await page.evaluate(() => { document.body.style.height = '3000px'; });
		await play(page);
		await until(() => input.includes('ready'), 'the game should start');
		const box = await page.locator('iframe').boundingBox();
		await page.mouse.move(box.x + 150, box.y + 75);
		await page.mouse.wheel(0, 100);
		await until(() => input.includes('wheel 0 -1'), `one notch should be one step, not ${input}`);
		// Firefox counts in lines, but only for a page that asks for the unit first.
		await page.frameLocator('iframe').locator('canvas').evaluate((canvas) => {
			let asked = false;
			const event = new WheelEvent('wheel', { bubbles: true, cancelable: true });
			Object.defineProperty(event, 'deltaMode', { get: () => { asked = true; return 1; } });
			Object.defineProperty(event, 'deltaY', { get: () => (asked ? -3 : -57) });
			canvas.dispatchEvent(event);
		});
		await until(() => input.includes('wheel 0 1'), `three lines should be one step, not ${input}`);

		await page.keyboard.press('a');
		await page.keyboard.press('Space');
		await until(() => input.includes('text [ ]'), 'the game should get the space');
		await page.keyboard.press('End');
		await page.waitForTimeout(300);
		assert.strictEqual(await page.evaluate(() => window.scrollY), 0, 'the page should not scroll');

		// With a real mouse this makes the game hear that the button was
		// released outside the player. Playwright's mouse can't show that: its
		// events don't follow a captured pointer into another process.
		const captured = page.frameLocator('iframe').locator('canvas').evaluate(canvas => new Promise((resolve) => {
			canvas.addEventListener('gotpointercapture', () => resolve(true));
			setTimeout(resolve, 3000, false);
		}));
		await page.waitForTimeout(100);
		await page.mouse.down();
		await page.mouse.move(box.x + 160, box.y + 75);
		assert.ok(await captured, 'the player should follow the mouse while a button is down');
		await page.close();
	});

	it('tells the game where a click is when the mouse has not moved', async () => {
		const page = await browser.newPage();
		const input = watch(page, 'input');
		await page.goto(`${site.url}/?game=input-game`);
		await play(page);
		await until(() => input.includes('ready'), 'the game should start');
		// Playwright always moves the mouse first, so press it from inside.
		await page.frameLocator('iframe').locator('canvas').evaluate((canvas) => {
			canvas.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 100, clientY: 75 }));
		});
		await until(() => input.some(line => line.startsWith('press ')), 'the game should get the click');
		// On the test page the canvas is 200 x 150 pixels, 50 from the left.
		assert.strictEqual(input.pop(), 'press 80 120');
		await page.close();
	});

	it('keeps music going after a long frame, unless the game pauses or stops it', async () => {
		const page = await browser.newPage();
		const sound = watch(page, 'sound');
		await page.goto(`${site.url}/?game=sound-game`);
		await play(page);
		await page.frameLocator('iframe').locator('canvas').click();
		// Each key, and whether the music should be playing a moment later.
		for (const [key, playing] of [['p', true], ['b', true], ['h', false], ['p', true], ['n', false], ['p', true], ['s', false]]) {
			/* eslint-disable no-await-in-loop */
			await page.keyboard.press(key);
			await until(() => sound.length, 'the game should answer');
			await page.waitForTimeout(400);
			sound.length = 0;
			await page.keyboard.press('x');
			await until(() => sound.length, 'the game should answer');
			assert.strictEqual(sound.pop(), `x ${playing}`, `after ${key}`);
			sound.length = 0;
			/* eslint-enable no-await-in-loop */
		}
		await page.close();
	});

	it('keeps the place of sounds, also when the game pauses them twice', async () => {
		const page = await browser.newPage();
		const place = watch(page, 'place');
		const listener = watch(page, 'listener');
		await page.goto(`${site.url}/?game=sound-game`);
		await play(page);
		await page.frameLocator('iframe').locator('canvas').click();
		const press = async (key) => {
			place.length = 0;
			await page.keyboard.press(key);
			await until(() => place.length, 'the game should answer');
			return Number(place.pop());
		};
		await press('t');
		assert.deepStrictEqual(listener, ['0 0 -1 0 1 0'], 'the listener should look into the screen');
		await until(async () => await press('a') > 0.6, 'the sound should play');
		const paused = await press('t');
		await press('t');
		await page.waitForTimeout(200);
		const again = await press('t');
		assert.ok(again > paused, `${again} should come after ${paused}`);
		const resumed = await press('t');
		assert.ok(resumed >= again && resumed < again + 0.3, `${resumed} should be close to ${again}`);
		const before = await press('a');
		const faster = await press('f');
		assert.ok(faster >= before && faster < before + 0.5, `${faster} should be close to ${before}`);

		await page.close();
	});

	it('survives sounds that end, start again or move fast', async () => {
		const page = await browser.newPage();
		const sound = watch(page, 'sound');
		await page.goto(`${site.url}/?game=sound-game`);
		await play(page);
		await page.frameLocator('iframe').locator('canvas').click();
		for (const key of ['p', 'e', 'r', 'v', 'x']) {
			/* eslint-disable no-await-in-loop */
			await page.keyboard.press(key);
			await until(() => sound.some(line => line.startsWith(`${key} `)), `the game should survive ${key}`);
			/* eslint-enable no-await-in-loop */
		}
		await page.close();
	});

	it('turns on the sound when the reader first does something in the game', async () => {
		const page = await browser.newPage();
		await page.addInitScript(() => {
			// As in Safari, which wants a click or a key first.
			window.AudioContext = class extends window.AudioContext {
				get state() {
					return this.on ? 'running' : 'interrupted';
				}

				resume() {
					this.on = true;
					console.log('audio on');
					return super.resume();
				}
			};
		});
		const audio = watch(page, 'audio');
		await page.goto(`${site.url}/?game=sound-game`);
		await play(page);
		assert.deepStrictEqual(audio, []);
		await page.frameLocator('iframe').locator('canvas').click();
		await until(() => audio.length, 'the sound should be on');
		await page.close();
	});

	it('lifts only the finger that the reader lifts', async () => {
		const page = await browser.newPage();
		const input = watch(page, 'input');
		await page.goto(`${site.url}/?game=input-game`);
		await play(page);
		await until(() => input.includes('ready'), 'the game should start');
		await page.frameLocator('iframe').locator('canvas').evaluate((canvas) => {
			const finger = id => new Touch({ identifier: id, target: canvas, clientX: 50 * id, clientY: 50 });
			const send = (type, touches, changed) => canvas.dispatchEvent(new TouchEvent(type, {
				bubbles: true, cancelable: true, touches: touches, targetTouches: touches, changedTouches: changed,
			}));
			// Like Firefox, use the same object for a finger every time.
			const first = finger(1);
			const second = finger(2);
			send('touchstart', [first], [first]);
			send('touchmove', [first], [first]);
			send('touchstart', [first, second], [second]);
			send('touchend', [first], [second]);
		});
		await until(() => input.includes('touch up'), 'the game should hear about the lifted finger');
		await page.waitForTimeout(200);
		assert.deepStrictEqual(input.filter(line => line.startsWith('touch')), ['touch down', 'touch down', 'touch up']);
		await page.close();
	});

	it('keeps a reply that NodeBB scrolled to in its place', async () => {
		const page = await browser.newPage();
		await page.addInitScript(() => {
			window.addEventListener('action:ajaxify.end', () => {
				window.replyTop = document.querySelector('.highlight').getBoundingClientRect().top;
			});
		});
		await page.goto(`${site.url}/?reply=1`);
		await page.waitForSelector('.lovejs-game');
		const [before, now] = await page.evaluate(() => [
			window.replyTop, document.querySelector('.highlight').getBoundingClientRect().top,
		]);
		assert.ok(Math.abs(now - before) < 2, `the reply went from ${before} to ${now}`);
		await page.close();
	});

	it('keeps the posts in view in their place when older ones load above', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?reply=1`);
		await page.waitForSelector('.lovejs-game');
		const moved = await page.evaluate(() => {
			const reading = document.querySelector('.highlight');
			reading.classList.remove('highlight');
			// NodeBB keeps the post in its place too, so the new one is in view.
			const older = document.createElement('div');
			older.setAttribute('component', 'post');
			older.dataset.pid = '7';
			older.innerHTML = '<div component="post/content"><p><a href="/game.love">Older game</a></p></div>';
			reading.before(older);
			window.scrollTo(0, older.offsetTop + 5);
			const before = reading.getBoundingClientRect().top;
			window.dispatchEvent(new CustomEvent('action:posts.loaded', { detail: { posts: [{ pid: 7 }] } }));
			if (!older.querySelector('.lovejs-game')) {
				throw new Error('the older post should have its player');
			}
			return reading.getBoundingClientRect().top - before;
		});
		assert.ok(Math.abs(moved) < 2, `the post moved ${moved} pixels`);
		await page.close();
	});

	it('works with the keyboard', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		await page.focus('.lovejs-overlay button');
		await page.keyboard.press('Enter');
		await page.waitForSelector('.lovejs-overlay', { state: 'hidden', timeout: 30000 });
		await page.focus('.lovejs-bar button:has-text("Stop")');
		await page.keyboard.press('Enter');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")');
		assert.strictEqual(await page.evaluate(() => document.activeElement.textContent.trim()), 'Play');
		await page.close();
	});

	it('keeps running while the reader downloads a file', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		await page.evaluate(() => {
			const link = document.createElement('a');
			link.href = '/file.zip';
			link.textContent = 'A file';
			document.body.append(link);
		});
		await play(page);
		const download = page.waitForEvent('download');
		await page.click('a:has-text("A file")');
		await download;
		await page.waitForTimeout(500);
		// The game must still answer to keys, not just be on the page.
		await page.frameLocator('iframe').locator('canvas').click();
		await page.keyboard.press('x');
		await until(async () => await readSave(page) === 'second', 'the game should still run');
		await page.close();
	});

	it('shows all of a game that switches to fullscreen and back', async () => {
		const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
		const sizes = watch(page, 'window');
		await page.goto(`${site.url}/?game=fullscreen-game`);
		await play(page);
		const canvas = page.frameLocator('iframe').locator('canvas');
		for (const size of ['1000x800', '320x240', '1000x800']) {
			// eslint-disable-next-line no-await-in-loop
			await canvas.click();
			// eslint-disable-next-line no-await-in-loop
			await until(() => sizes.at(-1) === size, `the game's window should become ${size}, not ${sizes}`);
			// eslint-disable-next-line no-await-in-loop
			assert.strictEqual(await canvasSize(page), size);
		}
		await page.close();
	});

	it('keeps the size a game asks for on small and high-density screens', async () => {
		const page = await browser.newPage({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 2 });
		const sizes = watch(page, 'window');
		await page.goto(`${site.url}/?game=resizable-game`);
		await play(page);
		await page.frameLocator('iframe').locator('canvas').click();
		await until(() => sizes.length, 'the game should open its window again');
		assert.deepStrictEqual(sizes, ['640x480']);
		assert.strictEqual(await canvasSize(page), '1280x960');
		assert.match(await page.locator('.lovejs-stage').getAttribute('style'), /640 \/ 480; max-width: min\(640px/);
		await page.close();
	});

	it('leaves the focus where the reader is typing', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		await page.evaluate(() => document.body.append(document.createElement('textarea')));
		await page.click('.lovejs-overlay button');
		await page.focus('textarea');
		await page.waitForSelector('.lovejs-overlay', { state: 'hidden', timeout: 30000 });
		await page.keyboard.type('hello');
		assert.strictEqual(await page.inputValue('textarea'), 'hello');
		// Any click in the game moves it there.
		await page.click('iframe', { button: 'right' });
		await until(() => page.evaluate(() => document.activeElement.tagName === 'IFRAME'), 'the game should have the focus');
		await page.close();
	});

	it('keeps running when the browser refuses something', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		await play(page);
		// Chrome does this when a game locks the mouse right after Escape.
		await page.frames()[1].evaluate(() => setTimeout(() => {
			Promise.reject(new DOMException('no', 'SecurityError'));
		}));
		await page.waitForTimeout(500);
		assert.strictEqual(await page.locator('.lovejs-stage iframe').count(), 1);
		await page.close();
	});

	it('gives games all the graphics that the browser has', async () => {
		const page = await browser.newPage();
		const graphics = watch(page, 'graphics');
		const depth = watch(page, 'depth');
		const focus = watch(page, 'focus');
		await page.goto(`${site.url}/?game=graphics-game`);
		await play(page);
		await until(() => depth.length, 'the game should start');
		assert.deepStrictEqual(graphics, ['rgba8 100 255 200 255']);
		assert.deepStrictEqual(depth, ['255 0'], 'the closest square should be in front');
		assert.ok(!focus.includes('false'), 'the game should not lose the focus');

		// Nor when the reader presses Fullscreen.
		await page.click('.lovejs-bar button:has-text("Fullscreen")');
		await page.waitForFunction(() => document.fullscreenElement);
		await page.evaluate(() => document.exitFullscreen());
		await page.waitForTimeout(300);
		assert.ok(!focus.includes('false'), 'the game should keep the focus');
		await page.close();
	});

	it('ends a game when the browser takes its graphics away', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?game=quit-game`);
		await play(page);
		await page.frameLocator('iframe').locator('canvas').evaluate((canvas) => {
			canvas.getContext('webgl').getExtension('WEBGL_lose_context').loseContext();
		});
		await page.waitForSelector('.lovejs-overlay:has-text("The game stopped with an error.")', { timeout: 5000 });
		await page.close();
	});

	it('says so when the browser cannot draw the game', async () => {
		const noWebGL = await chromium.launch({
			executablePath: process.env.CHROMIUM_PATH || undefined,
			args: ['--disable-3d-apis'],
		});
		const page = await noWebGL.newPage();
		await page.goto(site.url);
		await page.click('.lovejs-overlay button');
		await page.waitForSelector('.lovejs-overlay:has-text("The game stopped with an error.")', { timeout: 30000 });
		await noWebGL.close();
	});

	it('stops the download when the reader presses Stop or leaves', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?game=slow`);
		await page.click('.lovejs-overlay button');
		await until(() => site.slow.open === 1, 'the download should start');
		await page.click('.lovejs-bar button:has-text("Stop")');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")');
		await until(() => site.slow.open === 0, 'Stop should end the download');

		await page.click('.lovejs-overlay button');
		await until(() => site.slow.open === 1, 'the download should start again');
		await page.evaluate(() => document.querySelector('.lovejs-game').remove());
		await until(() => site.slow.open === 0, 'leaving should end the download');
		await page.close();
	});

	it('stops at once while the player itself is still loading', async () => {
		const page = await browser.newPage();
		await page.route('**/player.js', () => {});
		await page.goto(site.url);
		await page.click('.lovejs-overlay button');
		await page.waitForSelector('.lovejs-stage iframe', { state: 'attached' });
		await page.click('.lovejs-bar button:has-text("Stop")');
		await page.waitForSelector('.lovejs-overlay button:has-text("Play")', { timeout: 1000 });
		await page.close();
	});

	it('makes players of game files only', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		const players = await page.evaluate(async (links) => {
			const found = [];
			for (const [href, className] of links) {
				const post = document.createElement('div');
				post.setAttribute('component', 'post/content');
				post.className = className || '';
				post.innerHTML = '<p>See <a>this</a></p>';
				post.querySelector('a').href = href;
				document.body.append(post);
				window.dispatchEvent(new Event('action:posts.loaded'));
				// eslint-disable-next-line no-await-in-loop
				await new Promise((resolve) => { setTimeout(resolve, 20); });
				if (post.querySelector('.lovejs-game')) {
					found.push(href);
				}
			}
			return found;
		}, [
			['/assets/uploads/files/1-game.love'],
			['/assets/uploads/files/1-game@1.0.love'],
			['https://example.com/profile/games/game.LOVE?dl=1'],
			// Pages about people on a .love domain.
			['/user/ann@example.love'],
			['/category/news@example.love'],
			['https://example.com/@ann@example.love'],
			['https://example.com/u/ann%40example.love'],
			['https://example.com/accounts/ann@example.love'],
			['https://bsky.app/profile/example.love'],
			['https://web.archive.org/web/2026/https://example.love'],
			// A post cut down to a few lines, as on the World page.
			['/assets/uploads/files/1-game.love', 'line-clamp-6'],
		]);
		assert.deepStrictEqual(players, [
			'/assets/uploads/files/1-game.love',
			'/assets/uploads/files/1-game@1.0.love',
			'https://example.com/profile/games/game.LOVE?dl=1',
		]);
		await page.close();
	});

	it('keeps a picture that links to a game, and stays out of tables', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		const result = await page.evaluate(async () => {
			const post = document.createElement('div');
			post.setAttribute('component', 'post/content');
			post.innerHTML = '<p><a href="/my%20game.love?n=1"><img src="data:," alt=""></a></p>' +
				'<table><tbody><tr><td><a href="/game.love">In a table</a></td></tr></tbody></table>';
			document.body.append(post);
			window.dispatchEvent(new Event('action:posts.loaded'));
			await new Promise((resolve) => { setTimeout(resolve, 50); });
			return {
				order: Array.from(post.children).map(child => child.className || child.tagName),
				names: Array.from(post.querySelectorAll('.lovejs-name')).map(name => name.textContent),
				picture: !!post.querySelector('p img'),
			};
		});
		assert.deepStrictEqual(result, {
			order: ['P', 'lovejs-game', 'TABLE', 'lovejs-game'],
			names: ['my game.love', 'In a table'],
			picture: true,
		});
		await page.close();
	});

	it('makes a player when a deleted post is restored', async () => {
		const page = await browser.newPage();
		await page.goto(`${site.url}/?deleted=1`);
		await page.waitForSelector('.lovejs-game');
		assert.strictEqual(await page.locator('.deleted .lovejs-game').count(), 0);

		// NodeBB takes the class off first, and then puts the text back.
		await page.evaluate(() => {
			const post = document.querySelector('.deleted');
			post.classList.remove('deleted');
			post.id = 'restored';
			post.firstElementChild.innerHTML = '<p><a href="/tall-game.love">Restored</a></p>';
		});
		await page.waitForSelector('#restored .lovejs-game', { timeout: 5000 });
		await page.close();
	});

	it('makes players again when a link preview replaces the post', async () => {
		const page = await browser.newPage();
		await page.goto(site.url);
		await page.waitForSelector('.lovejs-game');
		// NodeBB fires no event for this.
		await page.evaluate(() => {
			document.querySelector('[component="post/content"]').innerHTML =
				'<p><a href="/game.love">New game</a></p><div>A preview</div>';
		});
		await page.waitForSelector('.lovejs-name:has-text("New game")');
		assert.strictEqual(await page.locator('.lovejs-game').count(), 1);
		await page.close();
	});
});
