'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const playerDir = path.join(__dirname, 'public', 'player');
const runtimeDir = path.join(__dirname, 'vendor', 'love.js');

// Sandbox flags for the player. Without allow-same-origin it gets an opaque
// origin, so games can't touch the forum's cookies, storage or DOM.
const sandbox = 'allow-scripts allow-pointer-lock';

// LÖVE ships LuaSocket, and love.js maps it to WebSockets to any host, so a
// game could phone home with whatever the player types. The forum page hands
// the player the game and the runtime, so it doesn't need network at all:
// the player may only load scripts from the forum and compile love.wasm.
// Images are data: URLs only, which love.js uses for custom mouse cursors.
// No 'unsafe-eval': love.js only uses eval for an error alert, which the
// sandbox blocks anyway, and a game that breaks the runtime's memory must
// not be able to reach it.
// In Safari 'self' matches nothing here, because the sandboxed player has no
// origin. So name the forum's address as well: the one in config.json, and the
// one the browser asked for, since a forum can have more than one.
function playerPolicy(host) {
	const forum = [forumOrigin(), `http://${host}`, `https://${host}`]
		.filter(origin => /^https?:\/\/[\w.-]+(:\d+)?$/.test(origin));
	return [
		`sandbox ${sandbox}`,
		"default-src 'none'",
		`script-src ${[...new Set(["'self'", ...forum])].join(' ')} 'wasm-unsafe-eval'`,
		"style-src 'unsafe-inline'",
		'img-src data:',
		"connect-src 'none'",
	].join('; ');
}

function forumOrigin() {
	try {
		return new URL(require.main.require('nconf').get('url')).origin;
	} catch (err) {
		return '';
	}
}

// Changes to our copy of love.js. Each one looks for `find` in the code and
// puts `before` or `after` next to it, or `replace` in its place. `lost` is what
// goes wrong without it.
const patches = [
	// love.js doesn't expose FS. We need it to read and restore saves.
	{
		lost: 'saves will not be kept',
		find: 'Module["FS_createDataFile"]=FS.createDataFile;',
		before: 'Module["FS"]=FS;',
	},

	// The main loop is only cancelled when the game quits. Without this the last
	// frame would stay on the screen as if the game had frozen.
	{
		lost: 'a game that quits will look frozen',
		find: 'function _emscripten_cancel_main_loop(){',
		after: 'if(Module["onQuit"])Module["onQuit"]();',
	},

	// The frame may not go fullscreen. When love.js reports that, SDL has already
	// told the game its window is as big as the screen, and never takes it back.
	// Let the player give the game a canvas that size instead. The callback makes
	// SDL read the window's size again.
	{
		lost: 'games that switch to fullscreen will be cut off',
		find: 'function __emscripten_do_request_fullscreen(target,strategy){',
		after: 'if(Module["onFullscreen"])return Module["onFullscreen"](true,strategy.canvasResolutionScaleMode,' +
			'function(){wasmTable.get(strategy.canvasResizedCallback)(37,0,strategy.canvasResizedCallbackUserData)});',
	},
	{
		lost: 'games that leave fullscreen will be cut off',
		find: 'function _emscripten_exit_fullscreen(){',
		after: 'if(Module["onFullscreen"])return Module["onFullscreen"](false);',
	},

	// love.audio.play, pause and stop for several sources at once pass ids where
	// this function wants the sources themselves, and throw.
	{
		lost: 'love.audio.stop() will crash games',
		find: 'setSourceState:function(src,state){',
		after: 'if(typeof src==="number"){src=AL.currentCtx.sources[src];src.ranDry=false}',
	},

	// When a frame takes long, or the tab was hidden, streamed music runs out of
	// queued sound. OpenAL then counts it as stopped, and LÖVE only queues more.
	// Remember that it ran out, and carry on when there is more to play.
	{
		lost: 'music may stop when the tab is hidden',
		find: 'AL.setSourceState(src,4116)}else if(src.type===4136&&src.looping)',
		before: 'src.ranDry=src.type===4137;',
	},
	{
		lost: 'music may stop when the tab is hidden',
		find: 'AL.setSourceState(src,4116);break',
		before: 'src.ranDry=src.type===4137;',
	},
	...['Stop', 'Pause'].map(name => ({
		lost: 'music may start again after it was stopped or paused',
		find: `function _alSource${name}(sourceId){`,
		after: 'if(AL.currentCtx&&AL.currentCtx.sources[sourceId])AL.currentCtx.sources[sourceId].ranDry=false;',
	})),
	{
		lost: 'music may stop when the tab is hidden',
		find: 'src.type=4137;',
		// Not if the game paused it in the same frame.
		after: 'if(src.ranDry&&src.state===4116){src.state=4114;src.bufOffset=0;src.bufStartTime=Number.NEGATIVE_INFINITY}' +
			'src.ranDry=false;',
	},

	// Browsers keep the sound off until the reader does something in the frame.
	// love.js tries once, and not at all when Safari calls the sound
	// "interrupted". Let the player turn it on.
	{
		lost: 'the sound may stay off in Safari',
		find: 'function autoResumeAudioContext(ctx,elements){',
		after: 'if(Module["onAudioContext"])return Module["onAudioContext"](ctx);',
	},

	// love.js forgets where in a sound it started playing. That's not the start
	// when the game paused or moved it before. So count from there, also when
	// LÖVE repeats that the sound doesn't loop, which it does for every frame.
	{
		lost: 'sounds may jump back when they are paused twice',
		find: 'src.bufOffset=(currentTime-src.audioQueue[0]._startTime)*src.playbackRate',
		after: '+src.audioQueue[0]._startOffset',
	},
	{
		lost: 'sounds may end too soon',
		find: 'audioSrc._startTime=currentTime-src.bufOffset/src.playbackRate',
		// It may have looped until now.
		before: 'src.bufOffset%=src.bufQueue[0].audioBuf.duration;',
		after: ';audioSrc._startOffset=0',
	},
	// A new pitch doesn't change how far the sound already was.
	{
		lost: 'sounds may end too soon or too late when their pitch changes',
		find: 'var audioSrc=src.audioQueue[0];if(!audioSrc){return}',
		after: 'var now=src.context.audioCtx.currentTime;' +
			'audioSrc._startOffset+=Math.max(0,now-audioSrc._startTime)*audioSrc.playbackRate.value;' +
			'audioSrc._startTime=Math.max(now,audioSrc._startTime);' +
			'if(src.type===4136)src.bufStartTime=audioSrc._startTime-audioSrc._startOffset/src.playbackRate;',
	},
	{
		lost: 'asking for the position of music that has ended will crash games',
		find: 'sourceTell:function(src){',
		after: 'if(!src.bufQueue[0].id)return 0;',
	},
	// Moving a sound looks at the buffer after the last one when the sound has
	// just ended, or when it is moved to its very end.
	{
		lost: 'playing a sound again right when it ends will crash games',
		find: 'if(src.bufQueue[src.bufsProcessed].audioBuf!==null){',
		replace: 'if(src.bufQueue[0].audioBuf!==null){',
	},
	{
		lost: 'moving a queueable source to its end will crash games',
		find: 'while(offset>src.bufQueue[src.bufsProcessed].audioBuf.duration){',
		replace: 'while(src.bufsProcessed<src.bufQueue.length-1&&offset>src.bufQueue[src.bufsProcessed].audioBuf.duration){',
	},
	{
		lost: 'moving a queueable source will crash games',
		find: 'audiobuf.duration',
		replace: 'audioBuf.duration',
	},
	// The Doppler effect divides by zero for a sound as fast as sound itself, and
	// makes the pitch zero for a listener that is. Browsers refuse the first, and
	// the second ends the sound.
	{
		lost: 'sounds that move fast will crash games',
		find: 'src.dopplerShift=(speedOfSound-dopplerFactor*vls)/(speedOfSound-dopplerFactor*vss)',
		replace: 'src.dopplerShift=Math.min(10,Math.max(.1,speedOfSound-dopplerFactor*vls)/' +
			'Math.max(.1,speedOfSound-dopplerFactor*vss))',
	},
	{
		lost: 'sounds with a greatest distance of zero will crash games',
		find: 'src.maxDistance=value;',
		replace: 'src.maxDistance=value=Math.max(value,1e-9);',
	},

	// The listener looks nowhere until the game says otherwise. OpenAL's default is
	// into the screen. Without it, browsers can't tell left from right.
	{
		lost: 'sounds may not come from the left or right',
		find: 'direction:[0,0,0],up:[0,0,0]}',
		replace: 'direction:[0,0,-1],up:[0,1,0]}',
	},

	// LÖVE asks for OpenGL ES 3 first. love.js says no, so LÖVE closes the window
	// and opens another, which tells the game that it lost the focus. Give it the
	// one that there is, and pass LÖVE's check of the version.
	{
		lost: 'games will think that they lose the focus when they start',
		find: 'if(glesContextVersion!=2){',
		before: 'if(glesContextVersion===3){glesContextVersion=2;GL.askedForES3=true}',
	},
	{
		lost: 'games may not start',
		find: 'function _emscripten_glGetString(name_){',
		after: 'if(name_===7938&&GL.askedForES3){GL.askedForES3=false;return stringToNewUTF8("OpenGL ES 3.0")}',
	},

	// The browser keeps the first context, so a game that asks for a depth buffer
	// later, with love.window.setMode, would never get it.
	{
		lost: 'games may not get a depth buffer',
		find: 'var ctx=canvas.getContext("webgl",webGLContextAttributes);',
		before: 'webGLContextAttributes.depth=true;',
	},

	// WebGL can do more than LÖVE thinks, because it uses other names. Add the
	// names that LÖVE looks for. For 8 bits a color in canvases and for depth with
	// stencil WebGL has none at all. 16-bit images are made into 8-bit ones below.
	{
		lost: 'canvases will only have 16 shades of each color',
		find: 'var exts=GLctx.getSupportedExtensions()||[];exts=',
		replace: 'var exts=(GLctx.getSupportedExtensions()||[])' +
			'.concat("OES_rgb8_rgba8","OES_packed_depth_stencil","EXT_texture_norm16");' +
			'if(exts.includes("WEBGL_compressed_texture_s3tc"))exts.push("EXT_texture_compression_s3tc");' +
			'if(exts.includes("WEBGL_depth_texture"))exts.push("OES_depth_texture");exts=',
	},
	// LÖVE uses these when they are listed, but love.js doesn't turn them on.
	{
		lost: 'some compressed images and canvases with mipmaps will crash games',
		find: 'var automaticallyEnabledExtensions=[',
		after: '"EXT_texture_compression_rgtc","OES_fbo_render_mipmap",',
	},

	// Depth with stencil has other numbers in WebGL, for the format and for the
	// place where it's attached.
	{
		lost: 'canvases with depth and stencil will crash games',
		find: 'function _emscripten_glRenderbufferStorage(x0,x1,x2,x3){',
		after: 'if(x1===35056)x1=34041;(GLctx.getParameter(36007)||{}).depthStencil=x1===34041;',
	},
	{
		lost: 'canvases with depth and stencil will crash games',
		find: 'function _emscripten_glFramebufferRenderbuffer(target,attachment,renderbuffertarget,renderbuffer){',
		after: 'if((GL.renderbuffers[renderbuffer]||{}).depthStencil)attachment=33306;',
	},
	{
		lost: 'canvases with depth and stencil will crash games',
		find: 'function _emscripten_glFramebufferTexture2D(target,attachment,textarget,texture,level){',
		after: 'if((GL.textures[texture]||{}).depthStencil)attachment=33306;',
	},

	// Two things about images. WebGL has no 16 bits a color, so use 8. And it has
	// no mipmaps if the sides aren't powers of two (npot). Show those without:
	// skip the smaller versions, and turn filters that need them (above 9729) into
	// the ones that don't. LÖVE only reserves the space with glTexImage2D.
	{
		lost: 'some images will crash games',
		find: 'function _emscripten_glTexImage2D(target,level,internalFormat,width,height,border,format,type,pixels){',
		after: 'if(type===5123&&format===6408){type=5121;internalFormat=6408}' +
			'if(target===3553){var tex=GLctx.getParameter(32873)||{};' +
			'if(!level){tex.npot=!!(width&width-1||height&height-1);tex.depthStencil=type===34042}' +
			'else if(tex.npot){if(level===1)_emscripten_glTexParameteri(3553,10241,GLctx.getTexParameter(3553,10241));return}}',
	},
	{
		lost: 'images with 16 bits a color will be wrong',
		find: 'GLctx.texSubImage2D(target,level,xoffset,yoffset,width,height,format,type,pixelData)',
		before: 'if(type===5123&&format===6408&&pixelData){type=5121;var bytes=new Uint8Array(pixelData.length);' +
			'for(var i=0;i<bytes.length;i++)bytes[i]=pixelData[i]>>8;pixelData=bytes}',
	},
	{
		lost: 'canvases with 16 bits a color will be read as black',
		find: 'GLctx.readPixels(x,y,width,height,format,type,pixelData)',
		before: 'if(type===5123&&format===6408){var bytes=new Uint8Array(pixelData.length);' +
			'GLctx.readPixels(x,y,width,height,format,5121,bytes);' +
			'for(var i=0;i<bytes.length;i++)pixelData[i]=bytes[i]*257;return}',
	},
	{
		lost: 'some images with mipmaps will crash games',
		find: 'function _emscripten_glGenerateMipmap(x0){',
		after: 'if(x0===3553&&(GLctx.getParameter(32873)||{}).npot)return;',
	},
	{
		lost: 'some images with mipmaps will be black',
		find: 'function _emscripten_glTexParameteri(x0,x1,x2){',
		after: 'if(x1===10241&&x2>9729&&x0===3553&&(GLctx.getParameter(32873)||{}).npot)x2=x2&1?9729:9728;',
	},

	// Firefox uses the same Touch objects for the next event, with the marks from
	// the last one still on them.
	{
		lost: 'lifting one finger may lift all of them in Firefox',
		find: 'var et=e.touches;for(var i=0;i<et.length;++i){var touch=et[i];',
		after: 'touch.isChanged=touch.onTarget=0;',
	},

	// This SDL passes on how far the browser would scroll, about 100 pixels for
	// one notch of the wheel. Turn it into notches the way later versions do.
	// Read deltaMode first: only then does Firefox count in lines, always three
	// for a notch. Its number of pixels depends on the font.
	{
		lost: 'the mouse wheel will be too fast',
		find: 'HEAPF64[wheelEvent+64>>3]=e["deltaX"];HEAPF64[wheelEvent+72>>3]=e["deltaY"];' +
			'HEAPF64[wheelEvent+80>>3]=e["deltaZ"];HEAP32[wheelEvent+88>>2]=e["deltaMode"];',
		before: 'var notch=[100,3,1/80][e["deltaMode"]];',
		after: 'for(var i=64;i<88;i+=8)HEAPF64[wheelEvent+i>>3]/=notch;',
	},
];

function warn(message) {
	try {
		require.main.require('winston').warn(message);
	} catch (err) {
		console.warn(message);
	}
}

async function loadRuntime() {
	let source = await fs.promises.readFile(path.join(runtimeDir, 'love.js'), 'utf8');
	patches.forEach(({ lost, find, before = '', after = '', replace = before + find + after }) => {
		if (!source.includes(find)) {
			warn(`[lovejs] This love.js build is not the expected one. Games will run, but ${lost}.`);
			return;
		}
		source = source.replaceAll(find, () => replace);
	});
	return source;
}

// Load the player files once and use a hash of their contents, and of the
// policy that browsers keep with them, as the build id. Player URLs include it,
// so browsers can cache them forever and never mix files from two plugin
// versions.
async function loadFiles() {
	const runtime = await loadRuntime();
	const [html, player, wasm] = await Promise.all([
		fs.promises.readFile(path.join(playerDir, 'index.html')),
		fs.promises.readFile(path.join(playerDir, 'player.js')),
		fs.promises.readFile(path.join(runtimeDir, 'love.wasm')),
	]);
	const files = {
		'player': { type: 'text/html; charset=utf-8', body: html },
		'player.js': { type: 'application/javascript; charset=utf-8', body: player },
		'love.js': { type: 'application/javascript; charset=utf-8', body: Buffer.from(runtime) },
		'love.wasm': { type: 'application/wasm', body: wasm },
	};
	const hash = crypto.createHash('sha256');
	Object.keys(files).forEach((name) => {
		hash.update(name).update(files[name].body);
	});
	hash.update(playerPolicy(''));
	return { build: hash.digest('hex').slice(0, 12), files };
}

const plugin = module.exports;
let build = '';

plugin.onLoad = async function ({ router }) {
	const loaded = await loadFiles();
	const { files } = loaded;
	build = loaded.build;

	// /lovejs/<build>/<file>. index.html uses relative URLs, so everything it
	// loads comes from the same build.
	router.get('/lovejs/:build/:file', (req, res, next) => {
		const file = Object.hasOwn(files, req.params.file) && files[req.params.file];
		if (!file) {
			return next();
		}
		// Pages rendered before an upgrade may still ask for an old build.
		// Serve the current files but don't let them be cached under that URL.
		const current = req.params.build === build;
		res.set({
			'Content-Type': file.type,
			'Cache-Control': current ? 'public, max-age=31536000, immutable' : 'no-cache',
			// The sandboxed player has a null origin, so for the browser it is
			// another site than the forum. The files are public anyway.
			'Cross-Origin-Resource-Policy': 'cross-origin',
		});
		if (req.params.file === 'player') {
			res.set('Content-Security-Policy', playerPolicy(req.get('host')));
			// NodeBB sets this when the forum may not be framed at all. The
			// policy above says who may frame the player: only the forum.
			res.removeHeader('X-Frame-Options');
		} else {
			res.set('Access-Control-Allow-Origin', '*');
		}
		res.send(file.body);
	});
};

plugin.getConfig = async function (config) {
	config.lovejs = { build };
	return config;
};

plugin._test = { loadRuntime, patches };
