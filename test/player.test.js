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
		await page.goto(`${site.url}/?game=network`);
		await play(page);
		await page.waitForTimeout(1000);
		assert.deepStrictEqual(sockets, []);
		assert.ok(blocked.length, 'the connection should be blocked by the player\'s policy');
		await page.close();
	});
});
