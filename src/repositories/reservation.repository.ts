import { ClientSession } from "mongoose";
import { Reservation } from "../models/reservation.model";

const populateOptions = [
  { path: "userId", select: "name email role", ordered: true },
  {
    path: "timeSlotId",
    ordered: true,
    select: "startTime endTime status courtId",
    populate: {
      path: "courtId",
      select: "name sport installationId",
      populate: { path: "installationId", select: "name address" },
    },
  },
];

export const reservationRepository = {
  create: async (data: Record<string, unknown>, session: ClientSession) => {
    const created = await new Reservation(data).save({ session });
    return Reservation.findById(created._id).session(session).populate(populateOptions).orFail();
  },
  findAll: (filters: Record<string, unknown> = {}) =>
    Reservation.find(filters).populate(populateOptions).sort({ createdAt: -1 }),
  findById: (id: string, session?: ClientSession) =>
    Reservation.findById(id).session(session ?? null).populate(populateOptions),
  cancelConfirmed: (id: string, session: ClientSession) =>
    Reservation.findOneAndUpdate(
      { _id: id, status: "CONFIRMED" },
      { status: "CANCELLED", cancelledAt: new Date() },
      { new: true, runValidators: true, session }
    ).populate(
      populateOptions
    ),
  existsByTimeSlot: (timeSlotId: string) => Reservation.exists({ timeSlotId }),
};
