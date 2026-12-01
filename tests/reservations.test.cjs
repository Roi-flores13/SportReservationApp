const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const { MongoMemoryReplSet } = require("mongodb-memory-server");
const { app } = require("../dist/app");
const { User } = require("../dist/models/user.model");
const { Installation } = require("../dist/models/installation.model");
const { Court } = require("../dist/models/court.model");
const { TimeSlot } = require("../dist/models/time-slot.model");
const { Reservation } = require("../dist/models/reservation.model");
const { reservationRepository } = require("../dist/repositories/reservation.repository");

jest.setTimeout(120_000);
const secret = "local_test_secret_for_reservations_only";
let mongo, server, baseUrl, ownerToken, otherToken, court, slot;

beforeAll(async () => {
  process.env.JWT_SECRET = secret;
  mongo = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await mongoose.connect(mongo.getUri());
  await Promise.all([User.init(), Installation.init(), Court.init(), TimeSlot.init(), Reservation.init()]);
  const [owner, other] = await User.create([
    { name: "Cliente uno", email: "uno@example.test", password: "unused" },
    { name: "Cliente dos", email: "dos@example.test", password: "unused" },
  ]);
  ownerToken = jwt.sign({ userId: String(owner._id) }, secret);
  otherToken = jwt.sign({ userId: String(other._id) }, secret);
  const installation = await Installation.create({
    name: "Sede de prueba", address: "Direccion de prueba", latitude: 20, longitude: -103,
  });
  court = await Court.create({ installationId: installation._id, name: "Cancha", sport: "futbol" });
  server = await new Promise((resolve, reject) => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
    listener.once("error", reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

beforeEach(async () => {
  await Reservation.deleteMany({});
  await TimeSlot.deleteMany({});
  const startTime = new Date(Date.now() + 86_400_000);
  slot = await TimeSlot.create({
    courtId: court._id, startTime, endTime: new Date(startTime.getTime() + 3_600_000),
  });
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await mongoose.disconnect();
  if (mongo) await mongo.stop();
});

async function request(method, path, token, body) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

const reserve = (token = ownerToken) =>
  request("POST", "/api/reservations", token, { timeSlotId: String(slot._id) });
const cancel = (id, token = ownerToken) =>
  request("PATCH", `/api/reservations/${id}/cancel`, token);
const slotStatus = async () => (await TimeSlot.findById(slot._id)).status;

test("201: reserva un horario y guarda el estado confirmado", async () => {
  const result = await reserve();
  expect(result.status).toBe(201);
  expect((await Reservation.findById(result.body._id)).status).toBe("CONFIRMED");
  expect(await slotStatus()).toBe("RESERVED");
});

test("409: dos solicitudes simultáneas solo crean una reserva", async () => {
  const results = await Promise.all([reserve(), reserve(otherToken)]);
  expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
  expect(await Reservation.countDocuments({ status: "CONFIRMED" })).toBe(1);
  expect(await slotStatus()).toBe("RESERVED");
});

test("403: otro cliente no puede consultar ni cancelar la reserva", async () => {
  const { body: booking } = await reserve();
  expect((await request("GET", `/api/reservations/${booking._id}`, otherToken)).status).toBe(403);
  expect((await cancel(booking._id, otherToken)).status).toBe(403);
  expect((await Reservation.findById(booking._id)).status).toBe("CONFIRMED");
});

test("cancelar conserva el historial y permite que otro cliente reserve", async () => {
  const { body: booking } = await reserve();
  expect((await cancel(booking._id)).status).toBe(200);
  expect(await slotStatus()).toBe("AVAILABLE");
  expect((await reserve(otherToken)).status).toBe(201);
  expect((await Reservation.findById(booking._id)).status).toBe("CANCELLED");
  expect(await Reservation.countDocuments({ status: "CONFIRMED" })).toBe(1);
});

test("un fallo al cancelar conserva la reserva confirmada y el horario ocupado", async () => {
  const { body: booking } = await reserve();
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(reservationRepository, "cancelConfirmed").mockRejectedValueOnce(new Error("Fallo controlado"));
  expect(await cancel(booking._id)).toEqual({
    status: 500, body: { error: "Error interno del servidor" },
  });
  expect(log).toHaveBeenCalled();
  expect(await slotStatus()).toBe("RESERVED");
  expect((await Reservation.findById(booking._id)).status).toBe("CONFIRMED");
  expect((await reserve(otherToken)).status).toBe(409);
});
