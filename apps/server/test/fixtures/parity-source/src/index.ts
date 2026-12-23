import { definePlugin } from "@tansuhq/sdk";

/** The source's one method: the key's length; a broken answer for "broken", a throw for "throws". */
export const source = {
  read: ({ key }: { key: string }) => {
    if (key === "throws") throw new Error("the source is down");
    return key === "broken" ? { value: "not a number" } : { value: key.length };
  },
};

/** Its share of a contract the parity plugin provides too. */
export const parts = { parts: ({ of }: { of: string }) => [`source ${of}`] };

export default definePlugin({
  setup(api) {
    api.provide("parity-source@1", source);
    api.provide("parity-parts@1", parts);
  },
});
