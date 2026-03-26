const startBroadcastButton = document.getElementById("startBroadcast");
const stopBroadcastButton = document.getElementById("stopBroadcast");
const startViewerButton = document.getElementById("startViewer");
const stopViewerButton = document.getElementById("stopViewer");
const localVideo = document.getElementById("localVideo");
const remoteVideo = document.getElementById("remoteVideo");
const statusBox = document.getElementById("status");
const logBox = document.getElementById("log");
const roleStatus = document.getElementById("roleStatus");
const socketStatus = document.getElementById("socketStatus");
const rtcStatus = document.getElementById("rtcStatus");
const broadcasterStatus = document.getElementById("broadcasterStatus");
const viewersStatus = document.getElementById("viewersStatus");
const signalStatus = document.getElementById("signalStatus");
const mediaStatus = document.getElementById("mediaStatus");
const pingStatus = document.getElementById("pingStatus");
const errorStatus = document.getElementById("errorStatus");

const rtcConfig = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

const statsState = {
  messagesIn: 0,
  messagesOut: 0,
  lastPingMs: null,
  lastError: "None",
  lastMediaBytes: 0,
};

let socket = null;
let clientId = null;
let role = null;
let localStream = null;
let viewerPeer = null;
let manualSocketClose = false;
let pingIntervalId = null;
let statsIntervalId = null;
const broadcasterPeers = new Map();

function setStatus(text) {
  statusBox.textContent = text;
}

function setText(node, text) {
  node.textContent = text;
}

function updateSignalStatus() {
  setText(
    signalStatus,
    `${statsState.messagesIn} in / ${statsState.messagesOut} out`,
  );
}

function setLastError(text) {
  statsState.lastError = text;
  setText(errorStatus, text);
}

function log(level, text, details = "") {
  const timestamp = new Date().toLocaleTimeString();
  const suffix = details ? ` | ${details}` : "";
  logBox.textContent = `[${timestamp}] [${level}] ${text}${suffix}\n${logBox.textContent}`;
}

function noteError(error, context) {
  const message = error?.message || String(error);
  setLastError(`${context}: ${message}`);
  log("ERROR", context, message);
}

function updateRoleStatus() {
  setText(roleStatus, role || "Not selected");
}

function updateSocketStatus(text) {
  setText(socketStatus, text);
}

function updateRtcStatus(text) {
  setText(rtcStatus, text);
}

function updateMediaStatus(text) {
  setText(mediaStatus, text);
}

function updateServerState(state) {
  setText(
    broadcasterStatus,
    state.broadcasterConnected ? `Online (${shortId(state.broadcasterId)})` : "Offline",
  );
  setText(viewersStatus, String(state.viewersCount));
}

function shortId(id) {
  return id ? id.slice(0, 8) : "n/a";
}

function startPingLoop() {
  stopPingLoop();
  pingIntervalId = window.setInterval(() => {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    send({
      type: "ping",
      clientTime: Date.now(),
    });
  }, 5000);
}

function stopPingLoop() {
  if (pingIntervalId) {
    window.clearInterval(pingIntervalId);
    pingIntervalId = null;
  }

  statsState.lastPingMs = null;
  setText(pingStatus, "n/a");
}

function startStatsLoop() {
  stopStatsLoop();
  statsIntervalId = window.setInterval(updateMediaStats, 2000);
}

function stopStatsLoop() {
  if (statsIntervalId) {
    window.clearInterval(statsIntervalId);
    statsIntervalId = null;
  }

  statsState.lastMediaBytes = 0;
}

async function updateMediaStats() {
  try {
    if (role === "broadcaster" && broadcasterPeers.size > 0) {
      let totalBytesSent = 0;

      for (const peer of broadcasterPeers.values()) {
        const stats = await peer.getStats();
        for (const report of stats.values()) {
          if (report.type === "outbound-rtp" && !report.isRemote) {
            totalBytesSent += report.bytesSent || 0;
          }
        }
      }

      const delta = totalBytesSent - statsState.lastMediaBytes;
      statsState.lastMediaBytes = totalBytesSent;
      updateMediaStatus(
        delta > 0
          ? `Sending (${formatBytes(totalBytesSent)} total)`
          : "Connected, waiting for media",
      );
      return;
    }

    if (role === "viewer" && viewerPeer) {
      let totalBytesReceived = 0;

      const stats = await viewerPeer.getStats();
      for (const report of stats.values()) {
        if (report.type === "inbound-rtp" && !report.isRemote) {
          totalBytesReceived += report.bytesReceived || 0;
        }
      }

      const delta = totalBytesReceived - statsState.lastMediaBytes;
      statsState.lastMediaBytes = totalBytesReceived;
      updateMediaStatus(
        delta > 0
          ? `Receiving (${formatBytes(totalBytesReceived)} total)`
          : "Connected, waiting for packets",
      );
      return;
    }

    updateMediaStatus(localStream ? "Local preview ready" : "No stream");
  } catch (error) {
    noteError(error, "Failed to read WebRTC stats");
  }
}

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function connectSocket(nextRole) {
  return new Promise((resolve, reject) => {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${protocol}//${window.location.host}`);

    updateSocketStatus("Connecting");
    setStatus(`Connecting as ${nextRole}...`);
    log("INFO", "Opening WebSocket", `role=${nextRole}`);

    ws.addEventListener("open", () => {
      socket = ws;
      manualSocketClose = false;
      role = nextRole;
      updateRoleStatus();
      updateSocketStatus("Connected");
      send({ type: "register", role: nextRole });
      startPingLoop();
      resolve();
    });

    ws.addEventListener("message", async (event) => {
      try {
        statsState.messagesIn += 1;
        updateSignalStatus();
        const message = JSON.parse(event.data);
        await handleSocketMessage(message);
      } catch (error) {
        noteError(error, "Failed to process WebSocket message");
      }
    });

    ws.addEventListener("close", (event) => {
      log("WARN", "Socket closed", `code=${event.code}`);
      if (!manualSocketClose) {
        setStatus("Disconnected");
      }
      updateSocketStatus("Disconnected");
      updateRtcStatus("Idle");
      cleanupPeers();
      stopPingLoop();
      stopStatsLoop();
      socket = null;
      manualSocketClose = false;
    });

    ws.addEventListener("error", () => {
      updateSocketStatus("Error");
      reject(new Error("WebSocket connection failed."));
    });
  });
}

function send(payload) {
  if (socket?.readyState === WebSocket.OPEN) {
    statsState.messagesOut += 1;
    updateSignalStatus();
    socket.send(JSON.stringify(payload));
  }
}

function cleanupPeers() {
  if (viewerPeer) {
    viewerPeer.close();
    viewerPeer = null;
  }

  for (const peer of broadcasterPeers.values()) {
    peer.close();
  }

  broadcasterPeers.clear();
  remoteVideo.srcObject = null;
  updateRtcStatus("Idle");
  updateMediaStatus(localStream ? "Local preview ready" : "No stream");
}

function closeSocket() {
  if (socket) {
    manualSocketClose = true;
    socket.close();
    socket = null;
  }
}

function stopLocalStream() {
  if (!localStream) {
    return;
  }

  for (const track of localStream.getTracks()) {
    track.stop();
  }

  localStream = null;
  localVideo.srcObject = null;
  updateMediaStatus("No stream");
}

function bindTrackDiagnostics(stream) {
  for (const track of stream.getTracks()) {
    log("INFO", "Local track ready", `${track.kind} state=${track.readyState}`);
    track.addEventListener("mute", () => {
      log("WARN", "Local track muted", track.kind);
    });
    track.addEventListener("unmute", () => {
      log("INFO", "Local track unmuted", track.kind);
    });
    track.addEventListener("ended", () => {
      log("WARN", "Local track ended", track.kind);
      updateMediaStatus("Capture stopped");
    });
  }
}

async function createBroadcasterPeer(viewerId) {
  if (!localStream) {
    log("WARN", "Cannot create peer", "No local stream");
    return;
  }

  const peer = new RTCPeerConnection(rtcConfig);
  broadcasterPeers.set(viewerId, peer);
  updateRtcStatus(`Broadcaster: ${broadcasterPeers.size} peer(s)`);
  log("INFO", "Creating broadcaster peer", `viewer=${shortId(viewerId)}`);

  for (const track of localStream.getTracks()) {
    peer.addTrack(track, localStream);
  }

  peer.onicecandidate = (event) => {
    if (event.candidate) {
      send({
        type: "signal",
        target: viewerId,
        candidate: event.candidate,
      });
    }
  };

  peer.onconnectionstatechange = () => {
    log(
      "INFO",
      "Broadcaster peer state changed",
      `${shortId(viewerId)} -> ${peer.connectionState}`,
    );
    updateRtcStatus(`Broadcaster: ${broadcasterPeers.size} peer(s)`);

    if (["failed", "closed", "disconnected"].includes(peer.connectionState)) {
      peer.close();
      broadcasterPeers.delete(viewerId);
      updateRtcStatus(`Broadcaster: ${broadcasterPeers.size} peer(s)`);
    }
  };

  peer.oniceconnectionstatechange = () => {
    log(
      "INFO",
      "ICE state changed",
      `${shortId(viewerId)} -> ${peer.iceConnectionState}`,
    );
  };

  const offer = await peer.createOffer();
  await peer.setLocalDescription(offer);

  send({
    type: "signal",
    target: viewerId,
    description: peer.localDescription,
  });

  startStatsLoop();
}

async function ensureViewerPeer(sourceId) {
  if (viewerPeer) {
    return viewerPeer;
  }

  const peer = new RTCPeerConnection(rtcConfig);
  viewerPeer = peer;
  updateRtcStatus("Viewer: connecting");
  log("INFO", "Creating viewer peer", `source=${shortId(sourceId)}`);

  peer.onicecandidate = (event) => {
    if (event.candidate) {
      send({
        type: "signal",
        target: sourceId,
        candidate: event.candidate,
      });
    }
  };

  peer.ontrack = (event) => {
    remoteVideo.srcObject = event.streams[0];
    updateMediaStatus("Remote stream attached");
    log(
      "INFO",
      "Remote track received",
      `${event.track.kind} streams=${event.streams.length}`,
    );
  };

  peer.onconnectionstatechange = () => {
    updateRtcStatus(`Viewer: ${peer.connectionState}`);
    log("INFO", "Viewer peer state changed", peer.connectionState);
    if (["failed", "closed", "disconnected"].includes(peer.connectionState)) {
      remoteVideo.srcObject = null;
      updateMediaStatus("Remote stream lost");
    }
  };

  peer.oniceconnectionstatechange = () => {
    log("INFO", "Viewer ICE state changed", peer.iceConnectionState);
  };

  startStatsLoop();
  return peer;
}

async function handleSocketMessage(message) {
  if (message.type === "welcome") {
    clientId = message.clientId;
    log("INFO", "Connected to signaling server", `client=${shortId(clientId)}`);
    return;
  }

  if (message.type === "server-state") {
    updateServerState(message.state);
    log(
      "INFO",
      "Server state updated",
      `broadcaster=${message.state.broadcasterConnected} viewers=${message.state.viewersCount}`,
    );
    return;
  }

  if (message.type === "pong") {
    if (message.clientTime) {
      statsState.lastPingMs = Date.now() - message.clientTime;
      setText(pingStatus, `${statsState.lastPingMs} ms`);
    }
    return;
  }

  if (message.type === "error") {
    setStatus(message.message);
    setLastError(message.message);
    log("ERROR", "Server error", message.message);
    return;
  }

  if (message.type === "info") {
    log("INFO", "Server info", message.message);
    setStatus(message.message);
    return;
  }

  if (message.type === "viewer-ready-local") {
    log("INFO", "Viewer registered", "Waiting for broadcaster offer");
    return;
  }

  if (message.type === "broadcaster-ready") {
    setStatus("Broadcasting");
    updateRtcStatus(`Broadcaster: ${broadcasterPeers.size} peer(s)`);
    updateMediaStatus("Local preview ready");
    log("INFO", "Broadcaster registered", `client=${shortId(clientId)}`);
    return;
  }

  if (message.type === "viewer-ready") {
    log("INFO", "Viewer joined", `viewer=${shortId(message.viewerId)}`);
    try {
      await createBroadcasterPeer(message.viewerId);
    } catch (error) {
      noteError(error, `Failed to create broadcaster peer for ${shortId(message.viewerId)}`);
    }
    return;
  }

  if (message.type === "viewer-left") {
    const peer = broadcasterPeers.get(message.viewerId);
    if (peer) {
      peer.close();
      broadcasterPeers.delete(message.viewerId);
      updateRtcStatus(`Broadcaster: ${broadcasterPeers.size} peer(s)`);
    }
    log("WARN", "Viewer left", `viewer=${shortId(message.viewerId)}`);
    return;
  }

  if (message.type === "broadcast-stopped") {
    setStatus("Broadcast stopped");
    cleanupPeers();
    log("WARN", "Broadcast stopped by broadcaster");
    return;
  }

  if (message.type !== "signal") {
    log("WARN", "Unhandled message type", message.type);
    return;
  }

  log(
    "INFO",
    "Signal received",
    `from=${shortId(message.source)} description=${Boolean(message.description)} candidate=${Boolean(message.candidate)}`,
  );

  if (role === "viewer") {
    const peer = await ensureViewerPeer(message.source);

    if (message.description) {
      await peer.setRemoteDescription(message.description);

      if (message.description.type === "offer") {
        const answer = await peer.createAnswer();
        await peer.setLocalDescription(answer);
        send({
          type: "signal",
          target: message.source,
          description: peer.localDescription,
        });
        setStatus("Receiving stream");
        updateRtcStatus("Viewer: answer sent");
      }
    }

    if (message.candidate) {
      await peer.addIceCandidate(message.candidate);
    }

    return;
  }

  const peer = broadcasterPeers.get(message.source);
  if (!peer) {
    log("WARN", "Signal ignored", `Peer ${shortId(message.source)} not found`);
    return;
  }

  if (message.description) {
    await peer.setRemoteDescription(message.description);
  }

  if (message.candidate) {
    await peer.addIceCandidate(message.candidate);
  }
}

async function startBroadcast() {
  try {
    setLastError("None");
    setStatus("Requesting tab capture...");
    updateRoleStatus();
    updateMediaStatus("Requesting capture");
    log("INFO", "Requesting display media", "audio=true");

    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: 24,
      },
      audio: true,
      preferCurrentTab: true,
    });

    localVideo.srcObject = localStream;
    bindTrackDiagnostics(localStream);
    await connectSocket("broadcaster");

    const [videoTrack] = localStream.getVideoTracks();
    if (videoTrack) {
      videoTrack.addEventListener("ended", stopBroadcast);
    }

    startBroadcastButton.disabled = true;
    stopBroadcastButton.disabled = false;
    startViewerButton.disabled = true;
    updateMediaStatus(
      localStream.getAudioTracks().length > 0
        ? "Local audio+video captured"
        : "Video captured, no audio track",
    );
    log(
      "INFO",
      "Broadcast started",
      `audioTracks=${localStream.getAudioTracks().length} videoTracks=${localStream.getVideoTracks().length}`,
    );
  } catch (error) {
    noteError(error, "Broadcast failed");
    setStatus("Broadcast start failed");
    stopLocalStream();
  }
}

function resetSessionState() {
  role = null;
  clientId = null;
  updateRoleStatus();
  updateSocketStatus("Disconnected");
  updateRtcStatus("Idle");
  updateMediaStatus("No stream");
}

function stopBroadcast() {
  log("INFO", "Stopping broadcast");
  cleanupPeers();
  stopLocalStream();
  closeSocket();
  stopPingLoop();
  stopStatsLoop();
  resetSessionState();
  setStatus("Broadcast stopped");
  startBroadcastButton.disabled = false;
  stopBroadcastButton.disabled = true;
  startViewerButton.disabled = false;
}

async function startViewer() {
  try {
    setLastError("None");
    await connectSocket("viewer");
    setStatus("Viewer connected");
    updateRtcStatus("Viewer: waiting for offer");
    updateMediaStatus("Waiting for remote stream");
    startViewerButton.disabled = true;
    stopViewerButton.disabled = false;
    startBroadcastButton.disabled = true;
    log("INFO", "Viewer connected", "Waiting for stream");
  } catch (error) {
    noteError(error, "Viewer failed");
    setStatus("Viewer connection failed");
  }
}

function stopViewer() {
  log("INFO", "Stopping viewer");
  cleanupPeers();
  closeSocket();
  stopPingLoop();
  stopStatsLoop();
  resetSessionState();
  setStatus("Viewer stopped");
  startViewerButton.disabled = false;
  stopViewerButton.disabled = true;
  startBroadcastButton.disabled = false;
}

startBroadcastButton.addEventListener("click", startBroadcast);
stopBroadcastButton.addEventListener("click", stopBroadcast);
startViewerButton.addEventListener("click", startViewer);
stopViewerButton.addEventListener("click", stopViewer);

updateRoleStatus();
updateSocketStatus("Disconnected");
updateRtcStatus("Idle");
updateMediaStatus("No stream");
updateSignalStatus();
setLastError("None");
setStatus("Idle");
log("INFO", "Diagnostics ready", "Open this page in two browser windows");
