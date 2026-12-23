# nodebb-plugin-lovejs

Play [LÖVE](https://love2d.org) games in NodeBB posts. A link to a `.love` file becomes a player that runs the game in the browser with [love.js](https://github.com/Davidobot/love.js).

This replaces `nodebb-plugin-punchdrunk`.

## Use

1. Install and activate the plugin, then rebuild and restart NodeBB.
2. In **Admin → Settings → Uploads**, add `love` and `zip` to the allowed file extensions. A `.love` file is a zip archive, and NodeBB 4.14.2 and later check the contents of an upload as well as its name, so with `love` alone they refuse it. Raise **Maximum File Size** on the same page if your members' games are larger; NodeBB's default is 2 MB.
3. In **Admin → Manage → Privileges**, under the global **Posting Privileges**, give **Upload Files** to `registered-users` or to the groups that may post games. By default NodeBB lets members upload images only.
4. Upload a `.love` file in a post, or link to one: `[My game](/assets/uploads/files/my-game.love)`.

The post shows a Play button, and nothing is downloaded until someone clicks it. A game that quits goes back to the Play button. The player has Stop, Fullscreen and Download buttons and takes the size of the game's window, scaled down to fit the post. Where the browser has no fullscreen for it, such as Safari on iPhone, Fullscreen makes the player fill the window instead.

Game files over 100 MB are not loaded.

Links on NodeBB's World page stay links, because that page only shows the first lines of a post. So do links to profiles that end in a `.love` domain, such as `https://bsky.app/profile/example.love`.

A link to a `.love` file on another site works only if that site allows cross-origin requests.

## Sandboxing

Games run in a sandboxed frame with its own origin. A game cannot read the forum's pages, cookies or storage, cannot open windows or dialogs, and cannot use the network, so LuaSocket connections fail. The frame may load nothing but scripts from the forum itself.

A game cannot make itself fullscreen; readers use the player's Fullscreen button. A game that tries gets a window the size of the screen, scaled down to fit the player. The player is never taller than 80% of the screen, whatever window size the game asks for. A game whose frame goes to another page is stopped.

Known limitations:

- Save files are kept in the reader's browser, per forum account and per game link, and are written within a second of the game changing them, and right away when it quits or the reader presses Stop. Stop asks the game to quit, so `love.quit` can save too, and ends it after three seconds if it does not. `love.quit` does not run when the reader leaves the page. If a reader plays the same game twice at once, in two tabs for example, the last one to save wins. Saves do not follow the reader to another browser or device. A game can keep up to 32 MB in 1000 files; larger saves are not kept. There is no limit on the total across games.
- A game also ends when its post is edited, or when NodeBB adds a link preview to the post.
- An error in one of LÖVE's own functions stops the game in love.js, even inside `pcall`. Examples are reading a file that does not exist, writing into a folder that does not exist, and a shader that does not compile. Check files with `love.filesystem.getInfo` first.
- Videos (`love.graphics.newVideo`) and turning off `t.modules.audio` in `conf.lua` stop the game too.
- `image:setWrap("repeat")` only works for images whose width and height are powers of two, and only those get mipmaps.
- A game can draw to one canvas at a time, so `love.graphics.setCanvas(a, b)` stops it.
- Text composed with an input method, as for Chinese and Japanese, does not reach the game.
- The extras of LuaJIT, such as `bit`, `ffi` and `goto`, are missing, since love.js uses plain Lua 5.1. A game that needs `bit` can bring a version written in Lua.
- Threads (`love.thread`) do not run: `start` returns `false` without an error.
- `love.event.quit("restart")` ends the game like any other quit; the reader can press Play again.
- A game that never yields, such as one that reads from standard input, can freeze the browser tab.

## Compatibility

- NodeBB 4.
- Games written for LÖVE 11. The runtime is love.js 11.4.1 in compatibility mode (bundled in `vendor/love.js`), which needs no special server headers. Its audio is less reliable than desktop LÖVE, and shaders must follow the stricter GLSL ES rules. See the [love.js notes](https://github.com/Davidobot/love.js#notes).

## Development

```sh
npm ci
npm run lint
npx playwright install chromium firefox webkit
npm test
```

The tests start the plugin's routes in Express and play small test games in Chromium, and one in Firefox and in WebKit, Safari's engine. Without those two browsers, their tests are skipped.

## Releasing

Bump `version` in `package.json` on `master` and push a matching `v<version>` tag. The publish workflow stages it on npm, then approve it there.

## License

CC0-1.0 or MIT, at your choice. love.js and LÖVE have their own licenses.
