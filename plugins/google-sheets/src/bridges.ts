import { type FormBody, type HostApi, invalid, isId, type Refusal } from "@tansuhq/sdk";
import { asc, eq } from "drizzle-orm";
import { bridgeClient, scriptUrl } from "./bridge-client.ts";
import { bridgeScript, sha256 } from "./bridge-script.ts";
import { type SheetClient, SheetError, spreadsheetId } from "./client.ts";
import { bridges } from "./schema.ts";

// The spreadsheets the user put a script in. Tansu makes the secret and the
// script; the user publishes it and gives back its address.

/** What the page may know of a bridge: never a secret. */
export type BridgeInfo = {
  id: number;
  spreadsheetId: string;
  spreadsheetTitle: string | null;
  url: string | null;
  /** The text to paste, while there is one to publish. */
  script: string | null;
};
type Api = Pick<HostApi, "db" | "http">;

/** 256 random bits: nobody finds them from their SHA-256, which is in the script. */
const newSecret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export function bridgeStore({ db, http }: Api) {
  const all = () => db.select().from(bridges).orderBy(asc(bridges.id));
  const MISSING: Refusal = { refused: "missing" };

  return {
    list: async (): Promise<BridgeInfo[]> =>
      Promise.all(
        (await all()).map(async ({ secret: _secret, nextSecret, ...bridge }) => ({
          ...bridge,
          script: nextSecret === null ? null : bridgeScript(await sha256(nextSecret)),
        })),
      ),

    /** Makes a script for a spreadsheet; for one that has a script, a new one with a new secret. */
    async add({ url }: FormBody): Promise<{ id: number } | Refusal> {
      const id = typeof url === "string" ? spreadsheetId(url) : null;
      if (!id) return invalid("url", "google-sheets:errors.url");
      const nextSecret = newSecret();
      const [bridge] = await db
        .insert(bridges)
        .values({ spreadsheetId: id, nextSecret })
        // The script in use goes on answering until the new one does.
        .onConflictDoUpdate({ target: bridges.spreadsheetId, set: { nextSecret } })
        .returning({ id: bridges.id });
      return bridge as { id: number };
    },

    /** Takes the published script's address, once the script there answers for that very spreadsheet. */
    async publish({ id, url: given }: FormBody): Promise<{ id: number } | Refusal> {
      const [bridge] = isId(id) ? await db.select().from(bridges).where(eq(bridges.id, id)).limit(1) : [];
      if (!bridge?.nextSecret) return MISSING;
      const url = typeof given === "string" ? scriptUrl(given) : null;
      if (!url) return invalid("url", "google-sheets:errors.scriptUrl");
      try {
        const secret = bridge.nextSecret;
        const sheet = await bridgeClient({ url, secret, fetch: http.fetch }).open();
        if (sheet.id !== bridge.spreadsheetId) return invalid("url", "google-sheets:errors.otherSheet");
        await db
          .update(bridges)
          .set({ url, secret, nextSecret: null, spreadsheetTitle: sheet.title })
          .where(eq(bridges.id, bridge.id));
        return { id: bridge.id };
      } catch (error) {
        if (error instanceof SheetError) return invalid("url", `google-sheets:problems.${error.problem}`);
        throw error;
      }
    },

    /** Forgets a script. It stays in the sheet, and answers nobody without the secret. */
    async remove({ id }: FormBody): Promise<{ id: number } | Refusal> {
      const [gone] = isId(id) ? await db.delete(bridges).where(eq(bridges.id, id)).returning({ id: bridges.id }) : [];
      return gone ?? MISSING;
    },

    /** Reads a spreadsheet through its script when it has one, and `otherwise` as every other. */
    client(id: string, otherwise: (id: string) => SheetClient): SheetClient {
      const way = async () => {
        const [bridge] = await db.select().from(bridges).where(eq(bridges.spreadsheetId, id)).limit(1);
        return bridge?.url && bridge.secret
          ? bridgeClient({ url: bridge.url, secret: bridge.secret, fetch: http.fetch })
          : otherwise(id);
      };
      return {
        open: async () => {
          const { title, tabs } = await (await way()).open();
          return { title, tabs };
        },
        read: async (titles) => (await way()).read(titles),
      };
    },
  };
}

export type BridgeStore = ReturnType<typeof bridgeStore>;
