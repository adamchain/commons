/** Copy for a host alert after one or more people join or tap Interested. */
export function joinAlertBody(
  names: string[],
  title: string,
  joined: boolean,
  communityName?: string,
): string {
  const who =
    names.length <= 1
      ? names[0] || "Someone"
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names[0]} and ${names.length - 1} others`;
  const verb = joined
    ? names.length <= 1
      ? "joined"
      : "joined"
    : names.length <= 1
      ? "is interested in"
      : "are interested in";
  if (communityName) return `${who} ${verb} "${title}" in ${communityName}`;
  if (joined) return `${who} joined your plan "${title}"`;
  return `${who} ${verb} your plan "${title}"`;
}

export function joinAlertIsInterested(body: string): boolean {
  return /interested/i.test(body);
}
