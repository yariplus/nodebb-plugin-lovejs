-- Test game: quits when Q is pressed, and saves while it quits.
function love.keypressed(key)
	if key == "q" then
		love.event.quit()
	end
end

function love.quit()
	love.filesystem.write("save.txt", "quit")
end

function love.draw()
	love.graphics.print("Press Q to quit", 10, 10)
end
