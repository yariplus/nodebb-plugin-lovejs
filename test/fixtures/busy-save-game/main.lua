-- Test game: writes a save on every frame.
local frames = 0

function love.update()
	frames = frames + 1
	love.filesystem.write("save.txt", tostring(frames))
end

function love.draw()
	love.graphics.print(frames, 10, 10)
end
