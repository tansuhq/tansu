/**
 * What makes two category names the same: their text without outer spaces,
 * case or a difference in how accents are encoded. Stored in `name_key`.
 */
export const nameKey = (name: string): string => name.trim().normalize("NFC").toLowerCase();
