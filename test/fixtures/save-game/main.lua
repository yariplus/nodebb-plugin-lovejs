-- Test game: writes save.txt on start, and again when X is pressed. If a
-- save already exists, it marks it as restored.
function love.load()
	if love.filesystem.getInfo("save.txt") then
		love.filesystem.write("save.txt", "restored:" .. love.filesystem.read("save.txt"))
	else
		love.filesystem.write("save.txt", "first")
	end
end

function love.keypressed(key)
	if key == "x" then
		love.filesystem.write("save.txt", "second")
	end
end

function love.draw()
	love.graphics.print("Press X to save", 10, 10)
end
