-- Test game: draws to a canvas and saves it, and shows an image with mipmaps whose
-- sides aren't powers of two.
local image

function love.load()
	local canvas = love.graphics.newCanvas(8, 8)
	love.graphics.setCanvas(canvas)
	love.graphics.clear(100 / 255, 0, 0)

	local data = love.image.newImageData(5, 3)
	data:mapPixel(function() return 0, 1, 0, 1 end)
	image = love.graphics.newImage(data, { mipmaps = true })
	love.graphics.draw(image, 4, 4, 0, 0.5)
	love.graphics.setCanvas()

	local pixels = canvas:newImageData()
	pixels:encode("png", "canvas.png")
	local red = pixels:getPixel(0, 0)
	local _, green = pixels:getPixel(4, 4)
	print("graphics " .. canvas:getFormat() .. " " .. math.floor(red * 255 + 0.5) .. " " .. green)
end

function love.draw()
	love.graphics.draw(image, 10, 10, 0, 8)
end
