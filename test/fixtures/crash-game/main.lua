-- Test game: reports what is left of an earlier play. When X is pressed, it
-- makes a folder, saves, and stops love.js by reading a missing file.
function love.load()
	local save = love.filesystem.getInfo("save.txt")
	local folder = love.filesystem.getInfo("slots", "directory")
	print("left " .. tostring(folder ~= nil) .. " " .. (save and os.time() - save.modtime or "none"))
end

function love.keypressed(key)
	if key == "x" then
		love.filesystem.createDirectory("slots")
		love.filesystem.write("save.txt", "before the crash")
		love.filesystem.read("missing.txt")
	end
end

function love.draw()
	love.graphics.print("Press X to crash", 10, 10)
end
