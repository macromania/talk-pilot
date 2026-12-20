import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { LiveClient } from "../extensions/talk-pilot/lib/live-client.mjs";

test("closing a connecting socket aborts the handshake", async () => {
    const sockets = [];
    const server = createServer((socket) => sockets.push(socket)).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const live = new LiveClient({ url: `ws://127.0.0.1:${server.address().port}/`, token: "t" });
    const connecting = live.connect({ model: "m" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await live.close();
    await assert.rejects(connecting);
    assert.equal(live.open, false);
    for (const socket of sockets) socket.destroy();
    server.close();
});
