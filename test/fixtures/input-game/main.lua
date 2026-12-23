-- Test game: reports what the reader does.
function love.load()
	print("input ready")
end

function love.textinput(text)
	print("input text [" .. text .. "]")
end

function love.wheelmoved(x, y)
	print("input wheel " .. x .. " " .. y)
end

function love.mousepressed(x, y)
	print("input press " .. x .. " " .. y)
end

function love.touchpressed(id, x, y)
	print("input touch down")
end

function love.touchreleased(id, x, y)
	print("input touch up")
end

function love.draw()
	love.graphics.print("Do something", 10, 10)
end
