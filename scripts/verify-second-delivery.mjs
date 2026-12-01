import assert from "node:assert/strict";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import mongoose from "mongoose";

process.env.JWT_SECRET = "verification_secret_with_at_least_32_characters";

const mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
await mongoose.connect(mongo.getUri("sportbook-delivery-2"));

const { app } = await import("../dist/app.js");
const { reservationRepository } = await import("../dist/repositories/reservation.repository.js");
const { timeSlotRepository } = await import("../dist/repositories/time-slot.repository.js");
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));

const address = server.address();
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(label, path, { expectedStatus = 200, token, ...options } = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;

  assert.equal(
    response.status,
    expectedStatus,
    `${label}: se esperaba HTTP ${expectedStatus}, se obtuvo ${response.status}\n${text}`
  );
  console.log(`OK  HTTP ${response.status}  ${label}`);
  return body;
}

try {
  const registration = await request("registro publico crea un CLIENT", "/api/auth/register", {
    method: "POST",
    expectedStatus: 201,
    body: JSON.stringify({
      name: "Cliente de Prueba",
      email: "cliente@sportbook.test",
      password: "secreto123",
      role: "ADMIN",
    }),
  });
  assert.equal(registration.user.role, "CLIENT");
  const clientToken = registration.token;

  await request("un CLIENT no puede crear instalaciones", "/api/installations", {
    method: "POST",
    expectedStatus: 403,
    token: clientToken,
    body: JSON.stringify({
      name: "Intento sin permiso",
      address: "Direccion de prueba",
      latitude: 20.6,
      longitude: -103.4,
    }),
  });

  const registerUser = (email) => request("registro de " + email, "/api/auth/register", {
    method: "POST", expectedStatus: 201,
    body: JSON.stringify({ name: "Usuario de prueba", email, password: "secreto123" }),
  });
  const other = await registerUser("otro@sportbook.test");
  await registerUser("admin@sportbook.test");
  const users = mongoose.connection.collection("users");
  const promoted = await users.updateOne(
    { email: "admin@sportbook.test" },
    { $set: { role: "ADMIN" } }
  );
  assert.equal(promoted.modifiedCount, 1);

  const adminLogin = await request("inicio de sesion con rol ADMIN", "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({
      email: "admin@sportbook.test",
      password: "secreto123",
    }),
  });
  assert.equal(adminLogin.user.role, "ADMIN");
  const adminToken = adminLogin.token;

  const installation = await request("ADMIN crea una instalacion", "/api/installations", {
    method: "POST",
    expectedStatus: 201,
    token: adminToken,
    body: JSON.stringify({
      name: "Unidad Deportiva de Prueba",
      address: "Avenida de Prueba 123",
      latitude: 20.607,
      longitude: -103.416,
    }),
  });

  const court = await request("ADMIN crea una cancha", "/api/courts", {
    method: "POST",
    expectedStatus: 201,
    token: adminToken,
    body: JSON.stringify({
      installationId: installation._id,
      name: "Cancha de Prueba",
      sport: "futbol",
    }),
  });

  const start = new Date(Date.now() + 24 * 60 * 60 * 1000);
  start.setUTCMinutes(0, 0, 0);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const timeSlot = await request("ADMIN publica un horario futuro", "/api/time-slots", {
    method: "POST",
    expectedStatus: 201,
    token: adminToken,
    body: JSON.stringify({
      courtId: court._id,
      startTime: start.toISOString(),
      endTime: end.toISOString(),
    }),
  });
  assert.equal(timeSlot.status, "AVAILABLE");
  const slotPath = `/api/time-slots/${timeSlot._id}`;
  const reserve = (token, expectedStatus) => request("intento de reserva", "/api/reservations", {
    method: "POST", token, expectedStatus, body: JSON.stringify({ timeSlotId: timeSlot._id }),
  });
  const originalCreate = reservationRepository.create;
  reservationRepository.create = async () => { throw new Error("Fallo controlado de insercion"); };
  try {
    await reserve(clientToken, 500);
    assert.equal((await request("rollback de alta deja horario disponible", slotPath)).status, "AVAILABLE");
    assert.equal(await mongoose.connection.collection("reservations").countDocuments(), 0);
  } finally {
    reservationRepository.create = originalCreate;
  }

  const reservation = await request("usuario autenticado reserva el horario", "/api/reservations", {
    method: "POST",
    expectedStatus: 201,
    token: clientToken,
    body: JSON.stringify({ timeSlotId: timeSlot._id }),
  });
  assert.equal(reservation.status, "CONFIRMED");
  const reservationPath = `/api/reservations/${reservation._id}`;
  await request("otro cliente no puede consultar reserva ajena", reservationPath, {
    token: other.token, expectedStatus: 403,
  });
  await request("otro cliente no puede cancelar reserva ajena", reservationPath + "/cancel", {
    method: "PATCH", token: other.token, expectedStatus: 403,
  });
  const originalCancel = reservationRepository.cancelConfirmed;
  reservationRepository.cancelConfirmed = async () => { throw new Error("Fallo controlado de cancelacion"); };
  try {
    await request("fallo durante cancelacion", reservationPath + "/cancel", {
      method: "PATCH", token: clientToken, expectedStatus: 500,
    });
    assert.equal((await request("rollback conserva horario reservado", slotPath)).status, "RESERVED");
    assert.equal((await request("rollback conserva reserva confirmada", reservationPath, {
      token: clientToken,
    })).status, "CONFIRMED");
  } finally {
    reservationRepository.cancelConfirmed = originalCancel;
  }

  await request("se rechaza una reservacion duplicada", "/api/reservations", {
    method: "POST",
    expectedStatus: 409,
    token: clientToken,
    body: JSON.stringify({ timeSlotId: timeSlot._id }),
  });

  const cancelled = await request(
    "el usuario cancela y conserva el historial",
    `/api/reservations/${reservation._id}/cancel`,
    {
      method: "PATCH",
      token: clientToken,
    }
  );
  assert.equal(cancelled.status, "CANCELLED");

  const releasedSlot = await request(
    "el horario vuelve a estar disponible",
    `/api/time-slots/${timeSlot._id}`
  );
  assert.equal(releasedSlot.status, "AVAILABLE");

  const history = await request("la cancelacion permanece en el historial", "/api/reservations", {
    token: clientToken,
  });
  assert.equal(history.length, 1);
  assert.equal(history[0].status, "CANCELLED");

  const secondReservation = await reserve(other.token, 201);
  await request("segundo cliente cancela su propia reserva", `/api/reservations/${secondReservation._id}/cancel`, {
    method: "PATCH", token: other.token,
  });

  const patchSlot = (status) => fetch(baseUrl + slotPath, {
    method: "PATCH",
    headers: { "content-type": "application/json", authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ status }),
  });
  const [patch, booking] = await Promise.all([
    patchSlot("BLOCKED"),
    fetch(baseUrl + "/api/reservations", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${clientToken}` },
      body: JSON.stringify({ timeSlotId: timeSlot._id }),
    }),
  ]);
  assert.deepEqual([patch.status, booking.status], booking.status === 201 ? [409, 201] : [200, 409]);
  const finalSlot = await request("estado final tras PATCH y POST simultaneos", slotPath);
  assert.equal(finalSlot.status, booking.status === 201 ? "RESERVED" : "BLOCKED");
  const confirmedCount = await mongoose.connection.collection("reservations")
    .countDocuments({ status: "CONFIRMED" });
  assert.equal(confirmedCount, booking.status === 201 ? 1 : 0);
  console.log(`OK  concurrencia PATCH ${patch.status} / POST ${booking.status}`);

  if (booking.status === 201) {
    const winner = await booking.json();
    await request("liberar horario para la segunda prueba", `/api/reservations/${winner._id}/cancel`, {
      method: "PATCH", token: clientToken,
    });
  } else {
    assert.equal((await patchSlot("AVAILABLE")).status, 200);
  }
  const originalUpdate = timeSlotRepository.updateUnreserved;
  let signalPatchReady;
  let releasePatch;
  const patchReady = new Promise((resolve) => { signalPatchReady = resolve; });
  const patchCanWrite = new Promise((resolve) => { releasePatch = resolve; });
  timeSlotRepository.updateUnreserved = async (...args) => {
    signalPatchReady();
    await patchCanWrite;
    return originalUpdate(...args);
  };
  const pendingPatch = patchSlot("BLOCKED");
  try {
    await Promise.race([patchReady, pendingPatch.then(() => { throw new Error("PATCH termino antes de escribir"); })]);
    await reserve(clientToken, 201);
  } finally {
    releasePatch();
    timeSlotRepository.updateUnreserved = originalUpdate;
    assert.equal((await pendingPatch).status, 409);
  }
  assert.equal((await request("la reserva ganadora conserva el horario", slotPath)).status, "RESERVED");
  console.log("OK  HTTP 409  PATCH rechazado aunque leyo AVAILABLE antes de la reserva");

  await users.updateOne({ email: "admin@sportbook.test" }, { $set: { role: "CLIENT" } });
  assert.equal((await patchSlot("AVAILABLE")).status, 403);
  console.log("OK  HTTP 403  token anterior pierde permiso ADMIN");
  await users.updateOne({ email: "otro@sportbook.test" }, { $set: { active: false } });
  await request("token anterior de usuario desactivado", "/api/auth/me", {
    token: other.token, expectedStatus: 401,
  });

  const actualFetch = globalThis.fetch;
  const weatherPath = `/api/installations/${installation._id}/weather`;
  try {
    for (const [label, expectedStatus, upstream] of [
      ["proveedor caido", 502, async () => { throw new Error("detalle privado"); }],
      ["JSON invalido", 502, async () => new Response("{invalido")],
      ["estructura invalida", 502, async () => Response.json({ current: { weather_code: 0 } })],
      ["proveedor lento", 504, async ({ signal }) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      })],
    ]) {
      globalThis.fetch = (url, options) => String(url).startsWith("https://api.open-meteo.com/")
        ? upstream(options) : actualFetch(url, options);
      const error = await request(label, weatherPath, { expectedStatus });
      assert.deepEqual(Object.keys(error), ["error"]);
      assert.ok(!error.error.includes("detalle privado"));
    }
  } finally {
    globalThis.fetch = actualFetch;
  }

  console.log("\nRESULTADO: entrega 2 verificada correctamente de inicio a fin.");
} finally {
  await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  await mongo.stop();
}
