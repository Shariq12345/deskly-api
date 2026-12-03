/**
 * Deskly API mock - stands in for the real Deskly service (port 4000).
 *
 *   GET    /health          public
 *   GET    /desks           ?zone=north|south|quiet
 *   GET    /desks/:id
 *   GET    /bookings        ?date=YYYY-MM-DD&deskId=
 *   POST   /bookings
 *   GET    /bookings/:id
 *   DELETE /bookings/:id
 *
 * All routes except /health require an X-API-Key header (default: demo-key).
 * desk-1 is pre-booked for tomorrow (bkg_seed01) so a 409 can be reproduced.
 */
const http = require("http");
const PORT = process.env.PORT || 4500;
const API_KEY = process.env.API_KEY || "demo-key";
const JSON_HEADER = { "Content-Type": "application/json" };
const STARTED_AT = Date.now();

const DESKS = [
  { id: "desk-1", label: "North 01", zone: "north", monitor: true, standing: false },
  { id: "desk-2", label: "North 02", zone: "north", monitor: true, standing: true },
  { id: "desk-3", label: "South 01", zone: "south", monitor: false, standing: false },
  { id: "desk-4", label: "South 02", zone: "south", monitor: true, standing: false },
  { id: "desk-5", label: "Quiet 01", zone: "quiet", monitor: true, standing: true },
  { id: "desk-6", label: "Quiet 02", zone: "quiet", monitor: false, standing: false },
];

function isoDate(days = 0) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function seedBookings() {
  return [
    {
      id: "bkg_seed01",
      deskId: "desk-1",
      date: isoDate(1),
      bookedBy: "priya@example.com",
      createdAt: new Date().toISOString(),
    },
  ];
}

function send(res, status, body) {
  res.writeHead(status, JSON_HEADER);
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { resolve(null); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const { method } = req;
  const parsed = new URL(req.url, "http://localhost");
  const path = parsed.pathname.replace(/\/+$/, "") || "/";
  const query = parsed.searchParams;

  // @endpoint GET /health
  if (method === "GET" && path === "/health") {
    return send(res, 200, {
      status: "ok",
      service: "deskly",
      version: "1.0.0",
      uptimeSeconds: Math.floor((Date.now() - STARTED_AT) / 1000),
    });
  }

  const isDeskly =
    path === "/desks" || path === "/bookings" ||
    /^\/desks\/[^/]+$/.test(path) || /^\/bookings\/[^/]+$/.test(path);

  if (!isDeskly) {
    return send(res, 404, { error: "NOT_FOUND", message: `No route for ${method} ${path}.` });
  }

  // API key check for every route except /health
  const key = req.headers["x-api-key"];
  if (!key) {
    return send(res, 401, {
      error: "MISSING_API_KEY",
      message: "Provide your key in the X-API-Key header.",
    });
  }
  if (key !== API_KEY) {
    return send(res, 403, {
      error: "INVALID_API_KEY",
      message: "The supplied X-API-Key is not valid.",
    });
  }

  let bookings = await pm.state.get("bookings");
  if (!bookings) {
    bookings = seedBookings();
    await pm.state.set("bookings", bookings);
  }

  // @endpoint GET /desks
  if (method === "GET" && path === "/desks") {
    const zone = query.get("zone");
    const desks = zone ? DESKS.filter((d) => d.zone === zone.toLowerCase()) : DESKS;
    const body = { count: desks.length, desks };
    if (zone) body.zone = zone.toLowerCase();
    return send(res, 200, body);
  }

  // @endpoint GET /desks/:id
  const deskMatch = path.match(/^\/desks\/([^/]+)$/);
  if (method === "GET" && deskMatch) {
    const desk = DESKS.find((d) => d.id === deskMatch[1]);
    if (!desk) {
      return send(res, 404, {
        error: "DESK_NOT_FOUND",
        message: `No desk exists with id ${deskMatch[1]}.`,
      });
    }
    return send(res, 200, desk);
  }

  // @endpoint GET /bookings
  if (method === "GET" && path === "/bookings") {
    const date = query.get("date");
    const deskId = query.get("deskId");
    const list = bookings.filter(
      (b) => (!date || b.date === date) && (!deskId || b.deskId === deskId)
    );
    return send(res, 200, { count: list.length, bookings: list });
  }

  // @endpoint POST /bookings
  if (method === "POST" && path === "/bookings") {
    const body = await readBody(req);
    if (body === null) {
      return send(res, 400, { error: "MALFORMED_JSON", message: "Request body is not valid JSON." });
    }
    const missing = ["deskId", "date"].filter((f) => !body[f]);
    if (missing.length) {
      return send(res, 400, {
        error: "VALIDATION_ERROR",
        message: "Both deskId and date are required to create a booking.",
        details: missing.map((field) => ({ field, issue: "required" })),
      });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.date)) {
      return send(res, 400, {
        error: "VALIDATION_ERROR",
        message: "date must be formatted as YYYY-MM-DD.",
        details: [{ field: "date", issue: "format" }],
      });
    }
    if (body.date < isoDate(0)) {
      return send(res, 400, {
        error: "VALIDATION_ERROR",
        message: "date must not be in the past.",
        details: [{ field: "date", issue: "past" }],
      });
    }
    if (!DESKS.find((d) => d.id === body.deskId)) {
      return send(res, 404, {
        error: "DESK_NOT_FOUND",
        message: `No desk exists with id ${body.deskId}.`,
      });
    }
    const conflict = bookings.find((b) => b.deskId === body.deskId && b.date === body.date);
    if (conflict) {
      return send(res, 409, {
        error: "DESK_UNAVAILABLE",
        message: `Desk ${body.deskId} is already booked on ${body.date}.`,
        conflictingBookingId: conflict.id,
      });
    }
    const booking = {
      id: "bkg_" + Math.random().toString(16).slice(2, 8).padEnd(6, "0"),
      deskId: body.deskId,
      date: body.date,
      bookedBy: body.bookedBy || "unassigned",
      createdAt: new Date().toISOString(),
    };
    bookings.push(booking);
    await pm.state.set("bookings", bookings);
    return send(res, 201, booking);
  }

  const bookingMatch = path.match(/^\/bookings\/([^/]+)$/);

  // @endpoint GET /bookings/:id
  if (method === "GET" && bookingMatch) {
    const booking = bookings.find((b) => b.id === bookingMatch[1]);
    if (!booking) {
      return send(res, 404, {
        error: "BOOKING_NOT_FOUND",
        message: `No booking exists with id ${bookingMatch[1]}.`,
      });
    }
    return send(res, 200, booking);
  }

  // @endpoint DELETE /bookings/:id
  if (method === "DELETE" && bookingMatch) {
    const idx = bookings.findIndex((b) => b.id === bookingMatch[1]);
    if (idx === -1) {
      return send(res, 404, {
        error: "BOOKING_NOT_FOUND",
        message: `No booking exists with id ${bookingMatch[1]}.`,
      });
    }
    bookings.splice(idx, 1);
    await pm.state.set("bookings", bookings);
    return send(res, 200, { released: true, bookingId: bookingMatch[1] });
  }

  return send(res, 405, { error: "METHOD_NOT_ALLOWED", message: `${method} is not supported on ${path}.` });
});

server.listen(PORT, () => console.log(`Deskly mock on port ${PORT}`));
