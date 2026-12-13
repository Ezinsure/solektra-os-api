/**
 * Ordering of tickets inside a project. Every ticket carries a whole-number rank with gaps between
 * neighbours, so one ticket can be placed between two others by changing only its own rank. When there is
 * no gap left, or many tickets share a rank, the whole project is renumbered once.
 *
 * Tickets are always read in this order: rank, then creation time, then id. The creation time and id
 * break ties between tickets that share a rank, so the order is the same on every screen.
 */

export const RANK_GAP = 1024;

export interface Ranked {
  id: string;
  rank: number;
}

export interface RankPlan {
  /** The rank the moved ticket should have. */
  rank: number;
  /** Every ticket whose rank must be written, including the moved one. */
  changes: Ranked[];
  /** True when other tickets had to be renumbered. */
  renumbered: boolean;
}

export interface Anchor {
  /** Place the ticket just above this one. */
  beforeId?: string;
  /** Place the ticket just below this one. */
  afterId?: string;
}

/**
 * `order` is the project's tickets in reading order. Returns the rank changes that put `movedId` at the
 * requested position. With no anchor the ticket goes to the end. Throws when the anchor is not in `order`.
 */
export function planRank(order: Ranked[], movedId: string, anchor: Anchor = {}): RankPlan {
  const moved = order.find((item) => item.id === movedId);
  if (!moved) throw new Error("The ticket is not in this project.");
  const rest = order.filter((item) => item.id !== movedId);

  let index = rest.length;
  const target = anchor.beforeId ?? anchor.afterId;
  if (target !== undefined) {
    const at = rest.findIndex((item) => item.id === target);
    if (at === -1) throw new Error("The ticket to place it next to is not in this project.");
    index = anchor.beforeId !== undefined ? at : at + 1;
  }

  const previous = rest[index - 1];
  const next = rest[index];

  let rank: number | null = null;
  if (!previous && !next) rank = RANK_GAP;
  else if (!previous && next) rank = next.rank - RANK_GAP >= 1 ? next.rank - RANK_GAP : null;
  else if (previous && !next) rank = previous.rank + RANK_GAP;
  else if (previous && next) {
    const middle = Math.floor((previous.rank + next.rank) / 2);
    rank = middle > previous.rank && middle < next.rank ? middle : null;
  }

  if (rank !== null) {
    return { rank, changes: rank === moved.rank ? [] : [{ id: movedId, rank }], renumbered: false };
  }

  const ordered = [...rest.slice(0, index), moved, ...rest.slice(index)];
  const changes: Ranked[] = [];
  ordered.forEach((item, position) => {
    const wanted = (position + 1) * RANK_GAP;
    if (item.rank !== wanted) changes.push({ id: item.id, rank: wanted });
  });
  return { rank: (ordered.indexOf(moved) + 1) * RANK_GAP, changes, renumbered: true };
}
