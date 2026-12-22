-- Test game: enters or leaves fullscreen on every click. The player must not
-- let it have the screen, but must show all of its window.
function love.mousepressed()
	love.window.setFullscreen(not love.window.getFullscreen())
end

function love.resize(width, height)
	print("window " .. width .. "x" .. height)
end

function love.draw()
	love.graphics.print("Click me", 10, 10)
end
