# love.js 11.4.1 (compatibility build)

`love.js` and `love.wasm` are copied unchanged from `src/compat/` of the
[love.js](https://github.com/Davidobot/love.js) npm package, version 11.4.1.
They are kept here so that installing the plugin does not also install the
love.js command line tool and its dependencies.

love.js is under the MIT license (see `LICENSE`). The runtime contains
[LÖVE](https://love2d.org) (zlib license) and the libraries it is built with,
each under its own license.

To update: copy `src/compat/love.js` and `src/compat/love.wasm` from the new
love.js package here, then check that the server still finds the marker in
`loadRuntime()` (the tests do this).
