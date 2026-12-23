import { type Money, roundMinor } from "@tansuhq/contracts";

/** The laws write euro; money is in cents. */
export const euro = (amount: number): Money => roundMinor(amount * 100);
