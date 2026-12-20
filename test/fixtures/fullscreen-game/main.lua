-- Test game: asks for fullscreen on every click. The player must not let
-- it.
function love.mousepressed()
	love.window.setFullscreen(true)
end

function love.draw()
	love.graphics.print("Click me", 10, 10)
end
