"use strict";
/* Lumibit Break Room 2324 — HTCPCP multiplayer server.
 * Static file host + WebSocket presence/requests. No DB; state lives in memory.
 * RFC 2324 / RFC 7168 are honored over the wire too: BREW/WHEN are sniffed off
 * the socket (Node's parser rejects them), GET/POST/PROPFIND on /pot-* go
 * through the normal handler. Try: curl -X BREW http://localhost:3000/pot-2 */
const http = require("http");
const net = require("net");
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

/* ---- HTCPCP (RFC 2324 / RFC 7168), for real ----
 * pot-0 = the teapot, pot-2 = the espresso machine (same ids the client UI uses). */
const ADDITIONS = new Set([ // RFC 2324 §2.2.2.1 addition-types we stock
  "cream", "half-and-half", "whole-milk", "part-skim", "skim", "non-dairy",
  "vanilla", "almond", "raspberry", "chocolate", "sugar", "xanthic-base",
  "whisky", "rum", "kahlua", "aquavit"
]);
const TEAS = ["green", "earl-grey", "chai", "mint"]; // matches the in-game teapot menu
const SERVER_HDR = "lumibit-htcpcp/1.0 (RFC 2324; RFC 7168)";

/* Decide an HTCPCP response. Returns { status, headers, body }. */
function htcpcp(method, target, hdrs) {
  const r = (status, headers, body) => ({ status, headers: headers || {}, body: body || "" });
  if (method === "WHEN") return r("200 OK", {}, "Milk pouring stopped. Enjoy.\n");
  const ct = (hdrs["content-type"] || "").toLowerCase();
  const pot = (target.match(/^\/pot-(\d+)/) || [])[1];
  if (pot === undefined) return r("404 Not Found", {}, "No such pot. Try /pot-0 (tea) or /pot-2 (coffee).\n");

  if (pot === "0") { // the teapot
    if (method === "PROPFIND") return r("207 Multi-Status", { "Content-Type": "application/xml; charset=utf-8" },
      `<?xml version="1.0"?>\n<multistatus><pot href="/pot-0"><tea>${TEAS.join("</tea><tea>")}</tea><dignity/><contempt level="mild"/></pot></multistatus>\n`);
    if (method === "GET") return r("300 Multiple Options",
      { Alternates: TEAS.map(t => `{"/pot-0/${t}" {type message/teapot}}`).join(", ") },
      "This is a teapot. Pick a tea (RFC 7168 §2.1.1):\n" + TEAS.map(t => `  /pot-0/${t}`).join("\n") + "\n");
    if (ct === "message/teapot") return r("202 Accepted", {}, "Steeping. Patience is an addition we always stock.\n");
    return r("418 I'm a teapot", { Safe: "no" }, "I'm a teapot. Short and stout. I cannot, will not, brew coffee. (RFC 2324 §2.3.2)\n");
  }
  if (pot === "2") { // the espresso machine
    if (method === "GET" || method === "PROPFIND") return r("200 OK", { "Content-Type": "application/json" },
      JSON.stringify({ pot: 2, state: "ready", additions: [...ADDITIONS] }) + "\n");
    const adds = (hdrs["accept-additions"] || "").split(",").map(s => s.trim()).filter(Boolean);
    const bad = adds.find(a => !ADDITIONS.has(a.toLowerCase()));
    if (bad) return r("406 Not Acceptable", { "Additions-List": [...ADDITIONS].join(", ") }, `Addition not available: ${bad}\n`);
    if (ct !== "message/coffeepot") return r("400 Bad Request", {}, "Content-Type must be message/coffeepot (RFC 2324 §3).\n");
    return r("202 Accepted", { Safe: "yes" }, `Brewing${adds.length ? " with " + adds.join(", ") : ""}. Say WHEN to stop the milk.\n`);
  }
  return r("404 Not Found", {}, "No such pot. Try /pot-0 (tea) or /pot-2 (coffee).\n");
}

/* ---- static server ---- */
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  if (p === "/health") { res.writeHead(200); return res.end("ok"); }
  if (p.startsWith("/pot-")) { // POST is the deprecated BREW alias (RFC 2324 §2.1.1)
    const method = req.method === "POST" ? "BREW" : req.method;
    const out = htcpcp(method, p, req.headers);
    res.writeHead(parseInt(out.status, 10), out.status.replace(/^\d+ /, ""), { Server: SERVER_HDR, ...out.headers });
    return res.end(out.body);
  }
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
  if (file !== PUB && !file.startsWith(PUB + path.sep)) { res.writeHead(403); return res.end("forbidden"); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(data);
  });
});

/* ---- raw socket front: Node's parser rejects BREW/WHEN, so sniff them first ----
 * Anything else is unshifted back and handed to the regular http server
 * (which keeps the ws upgrade path intact). */
const front = net.createServer(sock => {
  sock.once("data", chunk => {
    const head = chunk.toString("latin1");
    if (!/^(BREW|WHEN) /.test(head)) {
      sock.pause(); sock.unshift(chunk);
      server.emit("connection", sock);
      sock.resume();
      return;
    }
    let buf = head; // accumulate until end of headers, then answer in HTCPCP
    const finish = () => {
      sock.removeListener("data", more);
      const lines = buf.split("\r\n");
      const [method, target] = lines[0].split(" ");
      const hdrs = {};
      for (const l of lines.slice(1)) { const i = l.indexOf(":"); if (i > 0) hdrs[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim(); }
      const out = htcpcp(method, target || "/", hdrs);
      const extra = Object.entries(out.headers).map(([k, v]) => `${k}: ${v}\r\n`).join("");
      sock.end(`HTTP/1.1 ${out.status}\r\nServer: ${SERVER_HDR}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(out.body)}\r\n${extra}\r\n${out.body}`);
    };
    const more = d => { buf += d.toString("latin1"); if (buf.length > 8192) return sock.destroy(); if (buf.includes("\r\n\r\n")) finish(); };
    sock.on("data", more);
    sock.setTimeout(5000, () => sock.destroy());
    if (buf.includes("\r\n\r\n")) finish();
  });
  sock.on("error", () => {});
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

/* drinks/items offline bots can pick — keys must match the client i18n lists */
const BOT_PICKS = {
  coffee: ["espresso", "cortado", "americano", "flatwhite", "latte", "cappuccino", "decaf"],
  tea: ["green", "earlgrey", "chai", "mint"],
  mercadona: ["water", "snack", "fruit", "sandwich", "energy", "chocolate"]
};

function handleRequest(me, m) {
  const reqId = reqSeq++;
  const kind = m.kind;
  const online = [...clients.values()].filter(c => c.id !== me.id);
  const offline = ROSTER.filter(r => r.id !== me.id && !clients.has(r.id));
  send(me.ws, { t: "request_open", reqId, kind, recipients: [...online, ...offline].map(c => c.id) });
  for (const c of online) {
    send(c.ws, { t: "incoming", reqId, kind, fromId: me.id, fromName: me.name });
  }
  // offline colleagues are asleep at their desks; they mumble an answer after a moment
  for (const r of offline) {
    setTimeout(() => {
      if (clients.get(me.id) !== me) return; // requester left or got taken over
      const accept = Math.random() < 0.65;
      const banter = Math.floor(Math.random() * 6);
      let detail;
      if (accept && BOT_PICKS[kind]) {
        const canSelf = kind === "coffee" || kind === "tea";
        detail = (canSelf && Math.random() < 0.15) ? "self"
          : BOT_PICKS[kind][Math.floor(Math.random() * BOT_PICKS[kind].length)];
      }
      send(me.ws, { t: "answer", reqId, fromId: r.id, fromName: r.name, accept, detail, banter, bot: 1 });
    }, 1500 + Math.random() * 5500);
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
      if (clients.has(r.id)) { const old = clients.get(r.id); send(old.ws, { t: "kicked" }); try { old.ws.close(); } catch {} } // takeover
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

front.listen(PORT, () => console.log(`[break-room-2324] http+ws+htcpcp on :${PORT}`));
