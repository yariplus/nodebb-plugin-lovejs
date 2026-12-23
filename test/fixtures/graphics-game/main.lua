-- Test game: draws to a canvas with depth and stencil and saves it, shows an image
-- with mipmaps whose sides aren't powers of two and one with 16 bits a color, and
-- draws with depth in a window that got its depth buffer late. Also tells whether
-- it has the focus.
local image, near, far

local function round(value)
	return math.floor(value * 255 + 0.5)
end

function love.focus(focus)
	print("focus " .. tostring(focus))
end

-- A square that is closer when z is higher.
local function square(z, r, g, b)
	return love.graphics.newMesh({ { "VertexPosition", "float", 3 }, { "VertexColor", "byte", 4 } }, {
		{ 0, 0, z, r, g, b }, { 100, 0, z, r, g, b }, { 100, 100, z, r, g, b }, { 0, 100, z, r, g, b },
	})
end

function love.load()
	love.window.setMode(320, 240, { depth = 16 })
	near, far = square(5, 1, 0, 0), square(-5, 0, 0, 1)

	local canvas = love.graphics.newCanvas(8, 8)
	love.graphics.setCanvas({ canvas, depth = true, stencil = true })
	love.graphics.clear(100 / 255, 0, 0)

	local data = love.image.newImageData(5, 3)
	data:mapPixel(function() return 0, 1, 0, 1 end)
	image = love.graphics.newImage(data, { mipmaps = true })
	love.graphics.draw(image, 4, 4, 0, 0.5)

	local deep = love.image.newImageData(1, 1, "rgba16")
	deep:setPixel(0, 0, 200 / 255, 200 / 255, 200 / 255, 1)
	love.graphics.draw(love.graphics.newImage(deep), 0, 2)
	local deepCanvas = love.graphics.newCanvas(1, 1, { format = "rgba16" })
	love.graphics.setCanvas(deepCanvas)
	love.graphics.clear(1, 0, 0)
	love.graphics.setCanvas()

	local pixels = canvas:newImageData()
	pixels:encode("png", "canvas.png")
	local red = pixels:getPixel(0, 0)
	local _, green = pixels:getPixel(4, 4)
	local _, _, blue = pixels:getPixel(0, 2)
	print("graphics " .. canvas:getFormat() .. " " .. round(red) .. " " .. round(green) .. " " .. round(blue) .. " " ..
		round((deepCanvas:newImageData():getPixel(0, 0))))
end

local asked
function love.draw()
	love.graphics.setDepthMode("less", true)
	love.graphics.draw(near)
	love.graphics.draw(far)
	love.graphics.setDepthMode()
	love.graphics.draw(image, 110, 10, 0, 8)
	if not asked then
		asked = true
		love.graphics.captureScreenshot(function(shot)
			local red, _, blue = shot:getPixel(50, 50)
			print("depth " .. round(red) .. " " .. round(blue))
		end)
	end
end
