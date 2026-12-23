// The script the user pastes in their spreadsheet (ADR 0025). It is text
// here because it runs at Google, and it reads: a word that writes has no
// place in it, which a test checks.

/** What the script answers with. A script of another version is replaced by the user, by hand. */
export const BRIDGE_VERSION = 1;

/** The script, for the secret with this SHA-256: whoever reads the script cannot call it. */
export const bridgeScript = (secretSha256: string): string => `/**
 * Lets Tansu read this spreadsheet, and only this one. It changes nothing.
 * To stop it: Deploy > Manage deployments > Archive.
 *
 * @OnlyCurrentDoc
 */
const VERSION = ${BRIDGE_VERSION};
const SECRET_SHA256 = "${secretSha256}";

function doPost(event) {
  const answer = (value) =>
    ContentService.createTextOutput(JSON.stringify({ tansu: VERSION, ...value })).setMimeType(
      ContentService.MimeType.JSON,
    );
  let request = {};
  try {
    request = JSON.parse(event.postData.contents) || {};
  } catch (error) {
    // Not from Tansu: refused below.
  }
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(request.secret))
    .map((byte) => ((byte + 256) % 256).toString(16).padStart(2, "0"))
    .join("");
  if (digest !== SECRET_SHA256) return answer({ problem: "secret" });

  const book = SpreadsheetApp.getActiveSpreadsheet();
  if (!Array.isArray(request.read)) {
    const tabs = book.getSheets().filter((tab) => tab.getType() === SpreadsheetApp.SheetType.GRID);
    return answer({
      id: book.getId(),
      title: book.getName(),
      tabs: tabs.map((tab) => ({ id: tab.getSheetId(), title: tab.getName() })),
    });
  }
  const zone = book.getSpreadsheetTimeZone();
  const cell = (value) =>
    Object.prototype.toString.call(value) === "[object Date]" ? Utilities.formatDate(value, zone, "yyyy-MM-dd") : value;
  return answer({
    tables: request.read.map((title) => {
      const tab = book.getSheetByName(title);
      return tab && tab.getDataRange().getValues().map((row) => row.map(cell));
    }),
  });
}
`;

/** Text as the SHA-256 the script compares, in lower-case hexadecimal. */
export async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
