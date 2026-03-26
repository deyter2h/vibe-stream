const path = require("path");
const http = require("http");
const { randomUUID } = require("crypto");
const express = require("express");
const { WebSocketServer, WebSocket } = require("ws");

const PORT = process.env.PORT || 3000;

const app = express();
app.use(express.static(path.join(__dirname, "public")));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

let broadcasterId = null;
const clients = new Map();

function getStatePayload() {
  let viewersCount = 0;

  for (const client of clients.values()) {
    if (client.role === "viewer") {
      viewersCount += 1;
    }
  }

  return {
    broadcasterConnected: Boolean(broadcasterId),
    broadcasterId,
    viewersCount,
    totalConnections: clients.size,
  };
}

function send(socket, payload) {
  if (socket?.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function broadcastToViewers(payload) {
  for (const client of clients.values()) {
    if (client.role === "viewer") {
      send(client.socket, payload);
    }
  }
}

function broadcastState() {
  const payload = { type: "server-state", state: getStatePayload() };

  for (const client of clients.values()) {
    send(client.socket, payload);
  }
}

function removeClient(clientId) {
  const client = clients.get(clientId);
  if (!client) {
    return;
  }

  clients.delete(clientId);

  if (client.role === "broadcaster") {
    broadcasterId = null;
    broadcastToViewers({ type: "broadcast-stopped" });
    broadcastState();
    return;
  }

  if (broadcasterId) {
    const broadcaster = clients.get(broadcasterId);
    send(broadcaster?.socket, { type: "viewer-left", viewerId: clientId });
  }

  broadcastState();
}

wss.on("connection", (socket) => {
  const clientId = randomUUID();

  clients.set(clientId, {
    id: clientId,
    role: null,
    socket,
  });

  send(socket, { type: "welcome", clientId });
  send(socket, { type: "server-state", state: getStatePayload() });

  socket.on("message", (rawMessage) => {
    let message;

    try {
      message = JSON.parse(rawMessage.toString());
    } catch (error) {
      send(socket, { type: "error", message: "Invalid JSON message." });
      return;
    }

    const client = clients.get(clientId);
    if (!client) {
      return;
    }

    if (message.type === "register") {
      if (message.role === "broadcaster") {
        if (broadcasterId && broadcasterId !== clientId) {
          send(socket, {
            type: "error",
            message: "A broadcaster is already active.",
          });
          return;
        }

        client.role = "broadcaster";
        broadcasterId = clientId;
        send(socket, { type: "broadcaster-ready" });
        broadcastState();

        for (const viewer of clients.values()) {
          if (viewer.role === "viewer") {
            send(socket, { type: "viewer-ready", viewerId: viewer.id });
          }
        }

        return;
      }

      if (message.role === "viewer") {
        client.role = "viewer";
        send(socket, { type: "viewer-ready-local" });
        broadcastState();

        if (broadcasterId) {
          const broadcaster = clients.get(broadcasterId);
          send(broadcaster?.socket, { type: "viewer-ready", viewerId: clientId });
        } else {
          send(socket, {
            type: "info",
            message: "Broadcaster not connected yet. Waiting for stream.",
          });
        }
      }

      return;
    }

    if (message.type === "signal") {
      const target = clients.get(message.target);
      if (!target) {
        send(socket, { type: "error", message: "Signal target not found." });
        return;
      }

      send(target.socket, {
        type: "signal",
        source: clientId,
        description: message.description || null,
        candidate: message.candidate || null,
      });

      return;
    }

    if (message.type === "ping") {
      send(socket, {
        type: "pong",
        clientTime: message.clientTime || null,
        serverTime: Date.now(),
      });
    }
  });

  socket.on("close", () => {
    removeClient(clientId);
  });

  socket.on("error", () => {
    removeClient(clientId);
  });
});

server.listen(PORT, () => {
  console.log(`Server listening on http://localhost:${PORT}`);
});

module.exports = server;
