-- Test game: tries to open a network connection when it starts. The player
-- must not allow it.
local status = "connecting"

function love.load()
	local socket = require("socket")
	local client = socket.tcp()
	client:settimeout(0)
	local ok, err = client:connect("127.0.0.1", 9)
	status = tostring(ok) .. " " .. tostring(err)
end

function love.draw()
	love.graphics.print(status, 10, 10)
end
