"use strict";
/* Lumibit Break Room 2324 — HTCPCP multiplayer server.
 * Static file host + WebSocket presence/requests. No DB; state lives in memory.
 * RFC 2324 / RFC 7168 are honored in spirit, not over the wire. */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 3000;
const PASSWORD = process.env.APP_PASSWORD || "cafe-2324"; // shared office password; override in Coolify
const PUB = path.join(__dirname, "public");
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json",
  ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon"
};

/* ---- hardcoded office roster (source of truth) ---- */
/* seat ids reference SEATS map in the client */
const ROSTER = [
  { id: "julian",  name: "Julian",  role: "boss",      seat: "g1_t2" },
  { id: "alina",   name: "Alina",   role: "developer", seat: "g1_b0" },
  { id: "dani",    name: "Dani",    role: "developer", seat: "g1_b1" },
  { id: "jaume",   name: "Jaume",   role: "developer", seat: "g1_b2" },
  { id: "jorge",   name: "Jorge",   role: "developer", seat: "g2_t0" },
  { id: "gonzalo", name: "Gonzalo", role: "developer", seat: "g2_t1" },
  { id: "adam",    name: "Adam",    role: "developer", seat: "g2_t2" },
  { id: "isa",     name: "Isa",     role: "support",   seat: "g2_b0" },
  { id: "julia",   name: "Julia",   role: "developer", seat: "g2_b1" },
  { id: "mark",    name: "Mark",    role: "pm",        seat: "g2_b2" }
];

/* ---- static server ---- */
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  if (p === "/health") { res.writeHead(200); return res.end("ok"); }
  if (req.method === "POST" && p === "/auth") {
    let body = "";
    req.on("data", d => { body += d; if (body.length > 10000) req.destroy(); });
    req.on("end", () => {
      let ok = false;
      try { ok = ("" + JSON.parse(body).password) === PASSWORD; } catch {}
      res.writeHead(ok ? 200 : 401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok }));
    });
    return;
  }
  const file = path.normalize(path.join(PUB, p));
  if (!file.startsWith(PUB)) { res.writeHead(403); return res.end("forbidden"); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
});

/* ---- websocket ---- */
const wss = new WebSocketServer({ server });
const clients = new Map(); // id -> { ws, id, name, role, x, y, dir, mood }
let reqSeq = 1;

const send = (ws, obj) => { try { ws.send(JSON.stringify(obj)); } catch (e) {} };
const broadcast = (obj, exceptId) => {
  for (const [id, c] of clients) { if (id === exceptId) continue; send(c.ws, obj); }
};
const presence = () =>
  [...clients.values()].map(c => ({ id: c.id, name: c.name, role: c.role, x: c.x, y: c.y, dir: c.dir, mood: c.mood }));

function handleRequest(me, m) {
  const reqId = reqSeq++;
  const kind = m.kind;
  // only colleagues actually connected to the office take part — no offline fakes
  const recipients = [...clients.values()].filter(c => c.id !== me.id);
  send(me.ws, { t: "request_open", reqId, kind, recipients: recipients.map(c => c.id) });
  for (const c of recipients) {
    send(c.ws, { t: "incoming", reqId, kind, fromId: me.id, fromName: me.name });
  }
}

wss.on("connection", ws => {
  let me = null;
  ws.on("message", raw => {
    let m; try { m = JSON.parse(raw); } catch { return; }

    if (m.t === "join") {
      if (PASSWORD && ("" + m.pass) !== PASSWORD) { send(ws, { t: "error", msg: "bad-auth" }); try { ws.close(); } catch {} return; }
      const r = ROSTER.find(x => x.id === m.id);
      if (!r) { send(ws, { t: "error", msg: "unknown user" }); return; }
      if (clients.has(r.id)) { try { clients.get(r.id).ws.close(); } catch {} } // takeover
      me = { ws, id: r.id, name: r.name, role: r.role, x: m.x | 0, y: m.y | 0, dir: m.dir || "down", mood: m.mood || "" };
      clients.set(r.id, me);
      send(ws, { t: "welcome", you: { id: r.id, name: r.name, role: r.role }, roster: ROSTER, users: presence() });
      broadcast({ t: "joined", user: { id: me.id, name: me.name, role: me.role, x: me.x, y: me.y, dir: me.dir, mood: me.mood } }, me.id);
      return;
    }
    if (!me) return;

    switch (m.t) {
      case "move":
        me.x = m.x | 0; me.y = m.y | 0; me.dir = m.dir;
        broadcast({ t: "moved", id: me.id, x: me.x, y: me.y, dir: me.dir }, me.id);
        break;
      case "mood":
        me.mood = ("" + (m.mood || "")).slice(0, 40);
        broadcast({ t: "mood", id: me.id, mood: me.mood });
        break;
      case "request":
        handleRequest(me, m);
        break;
      case "respond": {
        const target = clients.get(m.toId);
        if (target) send(target.ws, { t: "answer", reqId: m.reqId, fromId: me.id, fromName: me.name, accept: m.accept, detail: m.detail, banter: -1 });
        break;
      }
      case "leaving":
        try { ws.close(); } catch {}
        break;
    }
  });

  ws.on("close", () => {
    if (me && clients.get(me.id) === me) { clients.delete(me.id); broadcast({ t: "left", id: me.id }); }
  });
});

server.listen(PORT, () => console.log(`[break-room-2324] http+ws on :${PORT}`));
