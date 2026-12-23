// Settings → Plugins → Who answers first (M5-01): the order in which the
// providers of a contract are asked, through /api/_tansu/contracts.

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export type Priority = { contract: string; providers: string[] };
export type PrioritiesState = { list: Priority[]; busy: boolean; failed: boolean };

const JSON_BODY = { accept: "application/json", "content-type": "application/json" };

/** The list with the provider at `index` moved by one place. */
export function moved(providers: readonly string[], index: number, delta: -1 | 1): string[] {
  const next = [...providers];
  const [taken] = next.splice(index, 1);
  if (taken !== undefined) next.splice(index + delta, 0, taken);
  return next;
}

const read = async (response: Response): Promise<Priority[]> => {
  if (!response.ok) throw new Error(String(response.status));
  return ((await response.json()) as { priorities: Priority[] }).priorities;
};

/**
 * Loads the orders into `set`; a failure to load shows nothing, because the
 * panel only matters to who has two providers. Returns the cleanup.
 */
export function startPriorities(fetch: Fetch, set: (state: PrioritiesState) => void): () => void {
  let live = true;
  fetch("/api/_tansu/contracts/priorities", { credentials: "same-origin", headers: { accept: "application/json" } })
    .then(read)
    .then((list) => live && set({ list, busy: false, failed: false }))
    .catch(() => {});
  return () => {
    live = false;
  };
}

/** Stores one contract's new order; on failure the old one is back, with a message. */
export async function saveOrder(
  fetch: Fetch,
  state: PrioritiesState,
  contract: string,
  order: string[],
  set: (state: PrioritiesState) => void,
): Promise<void> {
  if (state.busy) return;
  const list = state.list.map((each) => (each.contract === contract ? { contract, providers: order } : each));
  set({ list, busy: true, failed: false });
  try {
    const response = await fetch(`/api/_tansu/contracts/${encodeURIComponent(contract)}/order`, {
      ...{ method: "PUT", credentials: "same-origin", headers: JSON_BODY },
      body: JSON.stringify({ order }),
    });
    set({ list: await read(response), busy: false, failed: false });
  } catch {
    set({ list: state.list, busy: false, failed: true });
  }
}
