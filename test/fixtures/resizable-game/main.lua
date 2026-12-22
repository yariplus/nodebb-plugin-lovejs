-- Test game: has a resizable window with a pixel for every pixel of the
-- screen, and opens it again on every click.
function love.mousepressed()
	love.window.setMode(640, 480, { resizable = true, highdpi = true })
	print("window " .. love.graphics.getWidth() .. "x" .. love.graphics.getHeight())
end

function love.draw()
	love.graphics.print("Click me", 10, 10)
end
