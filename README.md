# Lumibit · Break Room 2324

A joke-but-functional multiplayer office game visualizing **HTCPCP** (RFC 2324) and the
tea extension (RFC 7168). Walk around a pixel replica of the Lumibit office, and ask
real colleagues — over WebSocket — for coffee, tea, lunch, a Mercadona run, or coffee outside.

> Errors are a feature, not a bug. `418 I'm a teapot`.

## What it does

- **Pick your name** to log in (10 hardcoded seats matching the real office layout).
- **Move** with arrows / WASD, **E** to interact. Touch d-pad on mobile.
- **Espresso machine** → offer a round to the whole office. Each colleague picks a drink
  (espresso, cortado, americano…) or *"I'll do it myself"* or declines — with banter.
- **Teapot** → RFC 7168 tea round, `PROPFIND`, or demand coffee and get a deadpan `418`.
- **Fridge / kitchen table** → invite everyone to eat.
- **Office door** → *I'm leaving* (log out), *Going to Mercadona* (take orders),
  *Coffee outside* (who joins?).
- **Status / mood** each user sets themselves.
- **Offline teammates** appear asleep at their desks and answer as bots.
- **Browser notifications** when someone pings you while the tab is hidden.
- **English / Spanish** toggle.

## Speak HTCPCP for real

The server answers actual RFC 2324 / RFC 7168 requests on the wire — `BREW` and `WHEN`
included (Node's HTTP parser rejects them, so the server sniffs them off the raw socket).

```bash
# brew coffee (Safe: yes, 202 Accepted)
curl -i -X BREW http://localhost:3000/pot-2 \
  -H 'Content-Type: message/coffeepot' -H 'Accept-Additions: Cream, Whisky'

# ask the teapot for coffee (418 I'm a teapot)
curl -i -X BREW http://localhost:3000/pot-0 -H 'Content-Type: message/coffeepot'

# brew tea on the teapot (RFC 7168)
curl -i -X BREW http://localhost:3000/pot-0 -H 'Content-Type: message/teapot'

# list teas (300 Multiple Options + Alternates header)   /   inspect the teapot
curl -i http://localhost:3000/pot-0
curl -i -X PROPFIND http://localhost:3000/pot-0

# stop pouring milk
curl -i -X WHEN http://localhost:3000/pot-2

# unstocked addition → 406 Not Acceptable + Additions-List
curl -i -X POST http://localhost:3000/pot-2 \
  -H 'Content-Type: message/coffeepot' -H 'Accept-Additions: Ketchup'
```

`POST` works as the deprecated `BREW` alias, per RFC 2324 §2.1.1.

## Layout

Two desk groups (3 seats each side), terrace (left), small room + office door (top),
TV room + WC (upper right), kitchen with coffee machine, teapot, fridge, water fountain,
and lunch table (lower right).

## Access

A shared **office password** gates the page (checked server-side, not embedded in the client).
Default is `cafe-2324`; override with the `APP_PASSWORD` env var.

Once entered, the browser persists the authorization **and** the chosen seat in `localStorage`,
so returning users skip straight back into the office. Leaving via the office door forgets the
seat (so the roster shows again) but keeps the authorization; clearing site data resets both.

## Run locally

```bash
npm install
APP_PASSWORD=cafe-2324 npm start
# open http://localhost:3000  (open several tabs / devices to test multiplayer)
```

Override the port with `PORT=8080 npm start`.

## Deploy on Coolify (Docker)

This repo ships a `Dockerfile`. In Coolify:

1. New Resource → **Application** → your Git repo (or upload).
2. Build pack: **Dockerfile**.
3. Port: **3000** (Coolify maps it to your domain; HTTPS upgrades the socket to `wss://` automatically — the client picks the right scheme).
4. Env: set **`APP_PASSWORD`** to your office password.
5. Deploy.

WebSockets work through Coolify's Traefik proxy out of the box; no extra config needed.
State is in-memory, so a redeploy resets presence (it's a coffee app — that's fine).

## Customize

- **Roster / seats** → `ROSTER` in `server.js` and `ROSTER_SEATS` + `SEATS` in `public/index.html`.
- **Office map** → tile builder + `ZONES` / `BLOCKS` / `OBJ` near the top of the client script.
- **Drinks, items, banter, moods** → the `I` i18n object (client) and the lists in `server.js`.
