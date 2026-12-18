import type { Link } from "./store";

const TEAMS_WEB = /^https:\/\/teams\.microsoft\.com\/l\/(message|chat|channel|meetup-join)\//i;

/**
 * The native-app form of a source link, or undefined when it has none and the stored web link is used.
 * Only the msteams: scheme is produced here; the stored link is never changed.
 */
export function appRef(link: Pick<Link, "kind" | "ref">): string | undefined {
  if (link.kind === "teams" && TEAMS_WEB.test(link.ref)) return link.ref.replace(/^https:/i, "msteams:");
  return undefined;
}
