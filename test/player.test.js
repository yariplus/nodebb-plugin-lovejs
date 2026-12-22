'use strict';

// Runs a real game in Chromium. Set CHROMIUM_PATH to use a different browser
// than the one Playwright installed.
const assert = require('assert');
const { describe, it, before, after } = require('node:test');
const { chromium } = require('playwright');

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

async function play(page) {
	await page.click('.lovejs-overlay button');
	await page.waitForSelector('.lovejs-overlay', { state: 'hidden', timeout: 30000 });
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
});
