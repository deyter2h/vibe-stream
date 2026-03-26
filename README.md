# Mini Stream

Minimal project for streaming a browser tab with audio using Node.js, WebSocket signaling and WebRTC.

## Features

- one `Node.js` server
- one open port for HTTP and WebSocket signaling
- broadcaster captures a browser tab with its audio
- viewer receives the stream via WebRTC

## Run

```bash
npm install
npm start
```

Open `http://localhost:3000`.

## Ports and network access

### What must be open in the current MVP

- Server: open `TCP 3000` inbound on the machine where `Node.js` is running.
- Clients (browser with broadcaster/viewer): allow outbound `HTTPS/WSS` to the server port, which in this project is also `3000`.
- Clients: allow outbound `UDP` for direct `WebRTC` media traffic.

### If everything is in the same local network

- Usually it is enough to open only `TCP 3000` on the server machine.
- On Windows, also allow `node.exe` in the firewall for private networks.

### If broadcaster and viewer connect over the internet

- You still need `TCP 3000` inbound on the server for the site and WebSocket signaling.
- Additionally, `WebRTC` needs peer-to-peer media exchange. In practice this means client networks must allow outbound `UDP`.
- The media stream does not go through fixed app ports in this MVP. Browsers use dynamic ports for `WebRTC`.

### Important limitation of the current version

- Right now the project uses only `STUN` and does not use `TURN`.
- Because of that, on strict NAT / corporate networks / some mobile networks, direct `WebRTC` may fail even if `TCP 3000` is open.
- In such networks, signaling will work, the page will open, but audio/video may not connect.

### If you want it to work more reliably everywhere later

- Add a `TURN` server.
- Then you usually also open:
- `UDP 3478` for TURN
- `TCP 3478` as fallback for TURN
- optionally `TCP 5349` for `TURNS` (TURN over TLS)
- plus a relay port range configured on the TURN server, often something like `UDP 49152-65535`

### Short answer

- For the current local MVP: open `TCP 3000` on the server.
- For stable internet use: `TCP 3000` on the app server is not enough, you will also need a `TURN` server and its ports.

## How to test

1. Open the page in two browser windows or on two devices in the same network.
2. In the first window, click `Start broadcast`.
3. Select a browser tab and enable `Share tab audio`.
4. In the second window, click `Join stream`.

## Notes

- This is a basic MVP without authentication, rooms and recording.
- `getDisplayMedia` support and tab audio sharing behavior depend on the browser.
- For internet access outside a local network, you may later need HTTPS and TURN.
