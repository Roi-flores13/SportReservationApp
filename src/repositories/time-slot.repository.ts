import { ClientSession } from "mongoose";
import { TimeSlot } from "../models/time-slot.model";

export const timeSlotRepository = {
  create: (data: Record<string, unknown>) => TimeSlot.create(data),
  findAll: (courtId?: string, status?: string) =>
    TimeSlot.find({ ...(courtId ? { courtId } : {}), ...(status ? { status } : {}) })
      .populate("courtId", "name sport installationId")
      .sort({ startTime: 1 }),
  findById: (id: string, session?: ClientSession) =>
    TimeSlot.findById(id).session(session ?? null).populate("courtId", "name sport installationId"),
  updateUnreserved: (id: string, current: { startTime: Date; endTime: Date; status: string }, data: Record<string, unknown>) =>
    TimeSlot.findOneAndUpdate({
      _id: id, status: current.status, startTime: current.startTime, endTime: current.endTime,
    }, data, { new: true, runValidators: true }).populate(
      "courtId",
      "name sport installationId"
    ),
  claimAvailableSlot: (id: string, session: ClientSession) =>
    TimeSlot.findOneAndUpdate(
      { _id: id, status: "AVAILABLE", startTime: { $gt: new Date() } },
      { status: "RESERVED" },
      { new: true, runValidators: true, session }
    ),
  releaseReservedSlot: (id: string, session: ClientSession) =>
    TimeSlot.updateOne({ _id: id, status: "RESERVED" }, { status: "AVAILABLE" }, { session }),
  deleteById: (id: string) => TimeSlot.findOneAndDelete({ _id: id, status: { $ne: "RESERVED" } }),
  existsByCourt: (courtId: string) => TimeSlot.exists({ courtId }),
};
