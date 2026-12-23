-- Test game: P plays streamed music and S stops all sound. B blocks the game
-- for longer than the music that is ready to play. H does that and pauses the
-- music at once, N pauses it in the next frame. E moves it to its end. T plays or
-- pauses a sound that isn't streamed, A tells how far that is, and F doubles its
-- speed. V plays it coming closer faster than sound. R plays a very short sound
-- again right when it ends.
local music, sound, short, pauseNext

-- Ten seconds of silence as a WAV file.
local function silence()
	local function number(value, bytes)
		local out = {}
		for i = 1, bytes do
			out[i] = string.char(value % 256)
			value = math.floor(value / 256)
		end
		return table.concat(out)
	end
	local rate, size = 44100, 882000
	return "RIFF" .. number(36 + size, 4) .. "WAVEfmt " .. number(16, 4) .. number(1, 2) .. number(1, 2) ..
		number(rate, 4) .. number(rate * 2, 4) .. number(2, 2) .. number(16, 2) .. "data" .. number(size, 4) ..
		string.rep("\0", size)
end

function love.load()
	music = love.audio.newSource(love.filesystem.newFileData(silence(), "music.wav"), "stream")
	music:setLooping(true)
	sound = love.audio.newSource(love.sound.newSoundData(441000, 44100, 16, 1), "static")
	print("listener " .. table.concat({ love.audio.getOrientation() }, " "))
	short = love.audio.newSource(love.sound.newSoundData(441, 44100, 16, 1), "static")
end

local function block()
	local start = love.timer.getTime()
	while love.timer.getTime() < start + 2 do end
end

function love.update()
	if pauseNext then
		pauseNext = false
		music:pause()
	end
end

function love.keypressed(key)
	if key == "p" then
		music:play()
	elseif key == "b" then
		block()
	elseif key == "h" then
		block()
		music:pause()
	elseif key == "n" then
		block()
		pauseNext = true
	elseif key == "s" then
		love.audio.stop()
	elseif key == "e" then
		music:seek(music:getDuration())
		music:tell()
	elseif key == "r" then
		short:play()
		block()
		short:tell()
		short:seek(0)
		short:play()
	elseif key == "v" then
		sound:setPosition(10, 0, 0)
		sound:play()
		sound:setVelocity(-1000, 0, 0)
	elseif key == "t" or key == "a" or key == "f" then
		if key == "t" and sound:isPlaying() then
			sound:pause()
		elseif key == "t" then
			sound:play()
		elseif key == "f" then
			sound:setPitch(2)
		end
		print("place " .. sound:tell())
		return
	end
	print("sound " .. key .. " " .. tostring(music:isPlaying()))
end

function love.draw()
	love.graphics.print("Listen", 10, 10)
end
