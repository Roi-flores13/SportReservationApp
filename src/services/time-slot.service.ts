import { AppError } from "../errors/app-error";
import { courtRepository } from "../repositories/court.repository";
import { reservationRepository } from "../repositories/reservation.repository";
import { timeSlotRepository } from "../repositories/time-slot.repository";
import { parseDate, requireObjectId, requireText } from "../utils/validation";

const VALID_STATUSES = ["AVAILABLE", "RESERVED", "BLOCKED"];

async function timeSlotData(body: Record<string, unknown>, partial = false) {
  const data: Record<string, unknown> = {};
  if (!partial || body.courtId !== undefined) {
    const id = requireText(body.courtId, "courtId");
    requireObjectId(id, "courtId");
    if (!(await courtRepository.findById(id))) throw new AppError(404, "Cancha no encontrada");
    data.courtId = id;
  }
  const start = body.startTime !== undefined ? parseDate(body.startTime, "startTime") : undefined;
  const end = body.endTime !== undefined ? parseDate(body.endTime, "endTime") : undefined;
  if (start && start.getTime() <= Date.now()) {
    throw new AppError(400, "startTime debe estar en el futuro");
  }
  if (!partial || start) data.startTime = start;
  if (!partial || end) data.endTime = end;
  if (!partial && (!start || !end)) throw new AppError(400, "startTime y endTime son obligatorios");
  if (start && end && end.getTime() - start.getTime() !== 60 * 60 * 1000) {
    throw new AppError(400, "El horario debe durar exactamente una hora");
  }
  if (body.status !== undefined) {
    if (body.status !== "AVAILABLE" && body.status !== "BLOCKED") {
      throw new AppError(400, "status manual debe ser AVAILABLE o BLOCKED");
    }
    data.status = body.status;
  }
  return data;
}

export const timeSlotService = {
  create: async (body: Record<string, unknown>) => timeSlotRepository.create(await timeSlotData(body)),
  list: (courtId?: string, status?: string) => {
    if (courtId) requireObjectId(courtId, "courtId");
    if (status && !VALID_STATUSES.includes(status)) {
      throw new AppError(400, "status debe ser AVAILABLE, RESERVED o BLOCKED");
    }
    return timeSlotRepository.findAll(courtId, status);
  },
  async get(id: string) {
    requireObjectId(id);
    const item = await timeSlotRepository.findById(id);
    if (!item) throw new AppError(404, "Horario no encontrado");
    return item;
  },
  async update(id: string, body: Record<string, unknown>) {
    requireObjectId(id);
    const current = await timeSlotRepository.findById(id);
    if (!current) throw new AppError(404, "Horario no encontrado");
    if (current.status === "RESERVED") {
      throw new AppError(409, "No se puede modificar directamente un horario con reservacion activa");
    }
    const data = await timeSlotData(body, true);
    const start = (data.startTime as Date | undefined) ?? current.startTime;
    const end = (data.endTime as Date | undefined) ?? current.endTime;
    if (start.getTime() <= Date.now()) {
      throw new AppError(400, "startTime debe estar en el futuro");
    }
    if (end.getTime() - start.getTime() !== 60 * 60 * 1000) {
      throw new AppError(400, "El horario debe durar exactamente una hora");
    }
    const updated = await timeSlotRepository.updateUnreserved(id, current, data);
    if (!updated) throw new AppError(409, "El horario cambio durante la operacion");
    return updated;
  },
  async remove(id: string) {
    requireObjectId(id);
    if (await reservationRepository.existsByTimeSlot(id)) {
      throw new AppError(409, "No se puede eliminar un horario que tiene historial de reservaciones");
    }
    const item = await timeSlotRepository.deleteById(id);
    if (!item && await timeSlotRepository.findById(id)) {
      throw new AppError(409, "El horario se encuentra reservado");
    }
    if (!item) throw new AppError(404, "Horario no encontrado");
  },
};
