import { z } from "zod";

/** `none`: no data; `partial`: the current month, or a later one with rows; `complete`: the rest. */
export const MonthStatusSchema = z.enum(["complete", "partial", "none"]);
export type MonthStatus = z.infer<typeof MonthStatusSchema>;
