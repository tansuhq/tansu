// The categories a new instance starts with. Invented for Tansu, loosely
// after the divisions of the UN's COICOP classification (ADR 0017: never the
// predecessor's list). The order is the order of the colours; the tenth and
// later ones are neutral. Changing this list changes new instances only.

export type StarterCategory = { en: string; it: string; fixed: boolean };

export const STARTER_CATEGORIES: readonly StarterCategory[] = [
  { en: "Housing", it: "Casa", fixed: true },
  { en: "Utilities", it: "Utenze", fixed: true },
  { en: "Groceries", it: "Spesa alimentare", fixed: false },
  { en: "Restaurants and bars", it: "Ristoranti e bar", fixed: false },
  { en: "Transport", it: "Trasporti", fixed: false },
  { en: "Health", it: "Salute", fixed: false },
  { en: "Clothing and personal care", it: "Abbigliamento e cura personale", fixed: false },
  { en: "Leisure and culture", it: "Svago e cultura", fixed: false },
  { en: "Travel", it: "Viaggi", fixed: false },
  { en: "Education and family", it: "Istruzione e famiglia", fixed: false },
  { en: "Taxes and insurance", it: "Tasse e assicurazioni", fixed: true },
  { en: "Other", it: "Altro", fixed: false },
];
