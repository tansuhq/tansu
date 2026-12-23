import type { InstrumentRef } from "@tansuhq/contracts";

// Yahoo's suffix for each market it quotes, by market identifier code
// (ISO 10383). From https://help.yahoo.com/kb/SLN2310.html, read 2026-12-23.
const SUFFIXES: Readonly<Record<string, string>> = {
  // United States: none.
  ...{ XNYS: "", XNAS: "", XASE: "", ARCX: "", BATS: "" },
  // Europe.
  ...{ XMIL: ".MI", MTAA: ".MI", ETFP: ".MI", XETR: ".DE", XFRA: ".F", XSTU: ".SG", XMUN: ".MU", XBER: ".BE" },
  ...{ XDUS: ".DU", XHAM: ".HM", XHAN: ".HA", XPAR: ".PA", XAMS: ".AS", XBRU: ".BR", XLIS: ".LS", XDUB: ".IR" },
  ...{ XOSL: ".OL", XMAD: ".MC", XLON: ".L", XSWX: ".SW", XWBO: ".VI", XSTO: ".ST", XCSE: ".CO", XHEL: ".HE" },
  ...{ XICE: ".IC", XTAL: ".TL", XRIS: ".RG", XLIT: ".VS", XWAR: ".WA", XPRA: ".PR", XBUD: ".BD", XBSE: ".RO" },
  ...{ XATH: ".AT", XIST: ".IS" },
  // Elsewhere.
  ...{ XTSE: ".TO", XTSX: ".V", XCNQ: ".CN", XMEX: ".MX", BVMF: ".SA", XBUE: ".BA", XSGO: ".SN", XASX: ".AX" },
  ...{ XNZE: ".NZ", XTKS: ".T", XHKG: ".HK", XSES: ".SI", XSHG: ".SS", XSHE: ".SZ", XKRX: ".KS", XKOS: ".KQ" },
  ...{ XTAI: ".TW", XBOM: ".BO", XNSE: ".NS", XBKK: ".BK", XIDX: ".JK", XKLS: ".KL", XJSE: ".JO", XTAE: ".TA" },
};

const YAHOO_SYMBOL = /^[A-Z0-9^][A-Z0-9.^=-]{0,39}$/;

/**
 * What Yahoo calls an instrument, or null when it cannot have it. Without an
 * exchange the symbol goes as it is, so `TNSW.MI` typed by the user works. On
 * a known exchange a dot or a space before a share class is Yahoo's hyphen.
 */
export function yahooSymbol({ symbol, exchange }: InstrumentRef): string | null {
  let name = symbol;
  if (exchange !== undefined) {
    const suffix = SUFFIXES[exchange];
    if (suffix === undefined) return null;
    // Hong Kong's codes are numbers, which Yahoo writes with four digits at least.
    const code = exchange === "XHKG" ? symbol.padStart(4, "0") : symbol;
    name = code.replace(/[. ]/g, "-") + suffix;
  }
  return YAHOO_SYMBOL.test(name) ? name : null;
}
