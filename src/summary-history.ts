import type { SessionEntry } from "@earendil-works/pi-coding-agent";

/** Public IDs: roots and child nodes use dag: handles; leaf sources are Pi entry IDs. */
export type SummaryHistory = (branch: SessionEntry[]) => {
  roots: string[];
  nodes: {
    id: string;
    depth: number;
    text: string;
    sources: string[];
    timestamp: string;
  }[];
};
