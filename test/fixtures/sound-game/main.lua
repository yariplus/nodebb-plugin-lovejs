-- Test game: P plays streamed music, B blocks the game for a while, and S
-- stops all sound.
local music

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
	local rate, size = 8000, 160000
	return "RIFF" .. number(36 + size, 4) .. "WAVEfmt " .. number(16, 4) .. number(1, 2) .. number(1, 2) ..
		number(rate, 4) .. number(rate * 2, 4) .. number(2, 2) .. number(16, 2) .. "data" .. number(size, 4) ..
		string.rep("\0", size)
end

function love.load()
	music = love.audio.newSource(love.filesystem.newFileData(silence(), "music.wav"), "stream")
	music:setLooping(true)
end

function love.keypressed(key)
	if key == "p" then
		music:play()
	elseif key == "b" then
		local start = love.timer.getTime()
		while love.timer.getTime() < start + 1.5 do end
	elseif key == "s" then
		love.audio.stop()
	end
	print("sound " .. key .. " " .. tostring(music:isPlaying()))
end

function love.draw()
	love.graphics.print("Listen", 10, 10)
end
