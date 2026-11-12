// Messages for the group's Discord channel (design: Integrazione Discord >
// Messaggi nel canale; Promemoria e fascia notturna; D-044, D-051, A-001,
// A-036, A-042, A-043, A-044).
// Pure functions: no I/O, no clock. Every message has an explicit
// `allowed_mentions` with exactly the mentioned users, and names from users
// are made harmless, so a draft or group name cannot mention anyone or add
// links.
import { draftTitle } from "@mtg-draft/shared";
import {
  NIGHT_SILENCE_RULE,
  SILENT_AT_NIGHT,
  type NightSilenceRule,
} from "../config";
import { isNightHour } from "../time-zone";

// Discord limit for `content`.
export const MAX_CONTENT_LENGTH = 2000;
// Execute Webhook flag: the message stays in the channel, the phone is quiet.
export const SUPPRESS_NOTIFICATIONS = 4096;
// Names longer than this are cut, so every message fits the content limit
// (at most 8 players are mentioned, MAX_REGISTRATION_MENTIONS in the
// «iscrizioni aperte» message).
const MAX_NAME_LENGTH = 100;

// Body of Execute Webhook.
export type WebhookMessage = {
  content: string;
  allowed_mentions: { parse: []; users: string[] };
  flags?: number;
};

export type MsgDraft = {
  id: string;
  name: string | null;
  // APP_BASE_URL without the trailing slash.
  baseUrl: string;
};

// The draft as the messages name it: the draft name, else the cube name,
// else none (M10-T14, D-064).
export function msgDraft(
  draft: { id: string; name: string | null; cubeName: string | null },
  baseUrl: string,
): MsgDraft {
  return {
    id: draft.id,
    name: draftTitle(draft.name, draft.cubeName),
    baseUrl,
  };
}

const ZERO_WIDTH_SPACE = "​";

// The name as plain text: one line, at most MAX_NAME_LENGTH characters,
// Markdown escaped, and a zero-width space after every `@`, so `@everyone`,
// `@here`, `<@id>`, `<@!id>` and `<@&id>` are not mentions.
export function safeName(name: string): string {
  const oneLine = name.replace(/\s+/g, " ").trim();
  const chars = [...oneLine];
  const short =
    chars.length > MAX_NAME_LENGTH
      ? `${chars.slice(0, MAX_NAME_LENGTH - 1).join("")}…`
      : oneLine;
  return short
    .replace(/[\\*_~`|[\]()<>#]/g, "\\$&")
    .replaceAll("@", `@${ZERO_WIDTH_SPACE}`);
}

// Inside a code block Markdown does not render: the plain name, backticks
// removed (the fence cannot be closed), control characters as spaces, cut
// like safeName.
function blockName(name: string): string {
  const clean = name.replace(/`/g, "").replace(/\p{Cc}/gu, " ");
  const chars = [...clean];
  return chars.length > MAX_NAME_LENGTH
    ? `${chars.slice(0, MAX_NAME_LENGTH - 1).join("")}…`
    : clean;
}

function message(content: string, users: string[]): WebhookMessage {
  return { content, allowed_mentions: { parse: [], users } };
}

function mention(discordId: string): string {
  return `<@${discordId}>`;
}

function mentions(discordIds: string[]): string {
  return discordIds.map(mention).join(" ");
}

// Joins the non-empty parts with a space.
function line(...parts: string[]): string {
  return parts.filter((part) => part !== "").join(" ");
}

function uniqueIds(discordIds: string[]): string[] {
  return [...new Set(discordIds)];
}

// " **name**", or "" for a draft without a name.
function boldName(draft: MsgDraft): string {
  return draft.name === null || draft.name.trim() === ""
    ? ""
    : ` **${safeName(draft.name)}**`;
}

function draftLink(draft: MsgDraft): string {
  return `[Apri il draft](${draft.baseUrl}/d/${draft.id})`;
}

export function buildDraftStartedMessage(
  draft: MsgDraft,
  discordIds: string[],
): WebhookMessage {
  const users = uniqueIds(discordIds);
  return message(
    line(
      `Il draft${boldName(draft)} è iniziato!`,
      mentions(users),
      draftLink(draft),
    ),
    users,
  );
}

// The wave of D-051: every seat has made pick `pickNo` of `round` (A-043).
export type PickDone = {
  round: number;
  pickNo: number;
  totalRounds: number;
  discordIds: string[];
};

export function buildPickDoneMessage(
  draft: MsgDraft,
  wave: PickDone,
): WebhookMessage {
  const users = uniqueIds(wave.discordIds);
  return message(
    line(
      `Tutti hanno scelto il pick ${String(wave.pickNo)}! Via al pick ${String(wave.pickNo + 1)} (round ${String(wave.round)} di ${String(wave.totalRounds)}) nel draft${boldName(draft)}.`,
      mentions(users),
      draftLink(draft),
    ),
    users,
  );
}

// The app picked for a player whose 15 minutes ran out (D-059, A-059). Nobody
// is mentioned and no card is named.
export function buildAutopickMessage(
  draft: MsgDraft,
  playerName: string,
): WebhookMessage {
  return message(
    line(
      `Tempo scaduto per **${safeName(playerName)}** nel draft${boldName(draft)}: l'app ha scelto al suo posto.`,
      draftLink(draft),
    ),
    [],
  );
}

export function buildReminderMessage(
  draft: MsgDraft,
  discordIds: string[],
): WebhookMessage {
  const users = uniqueIds(discordIds);
  return message(
    line(
      users.length === 1
        ? `Hey ${mentions(users)}, devi aprire il pacchetto nel draft${boldName(draft)}!`
        : `Hey ${mentions(users)}, dovete aprire il pacchetto nel draft${boldName(draft)}!`,
      draftLink(draft),
    ),
    users,
  );
}

export type RoundStarted = {
  round: number;
  totalRounds: number;
  discordIds: string[];
};

export function buildRoundStartedMessage(
  draft: MsgDraft,
  round: RoundStarted,
): WebhookMessage {
  const users = uniqueIds(round.discordIds);
  return message(
    line(
      `Inizia il round ${String(round.round)} di ${String(round.totalRounds)} nel draft${boldName(draft)}.`,
      mentions(users),
      draftLink(draft),
    ),
    users,
  );
}

// At most this many members are mentioned in the «iscrizioni aperte»
// message, the first to join the group (A-050). Keeps content within
// MAX_CONTENT_LENGTH and under Discord's 100 allowed users.
export const MAX_REGISTRATION_MENTIONS = 50;

// The admin opened the registrations (D-058). `discordIds` are the group's
// members without the admin, by date of joining (A-049); with none the
// message mentions nobody (A-051).
export function buildRegistrationsOpenMessage(
  draft: MsgDraft,
  discordIds: string[],
): WebhookMessage {
  const users = uniqueIds(discordIds).slice(0, MAX_REGISTRATION_MENTIONS);
  return message(
    line(
      `Iscrizioni aperte per il draft${boldName(draft)}: partecipa!`,
      mentions(users),
      draftLink(draft),
    ),
    users,
  );
}

// " "Name"", or "" for a draft without a name (M10-T38).
function quotedName(draft: MsgDraft): string {
  return draft.name === null || draft.name.trim() === ""
    ? ""
    : ` "${safeName(draft.name)}"`;
}

// Someone joined the draft by themselves (M10-T38, D-096). No link; the
// message mentions only that user.
export function buildPlayerJoinedMessage(
  draft: MsgDraft,
  discordId: string,
): WebhookMessage {
  return message(
    `${mention(discordId)} si è unito al draft${quotedName(draft)}`,
    [discordId],
  );
}

// The admin added someone to the draft (M10-T38, D-096).
export function buildPlayerAddedMessage(
  draft: MsgDraft,
  discordId: string,
): WebhookMessage {
  return message(
    `${mention(discordId)} è stato aggiunto al draft${quotedName(draft)}`,
    [discordId],
  );
}

// No mentions (A-036).
export function buildDraftDoneMessage(draft: MsgDraft): WebhookMessage {
  return message(
    `Il draft${boldName(draft)} è finito: costruite i mazzi! ${draftLink(draft)}`,
    [],
  );
}

// The admin deleted the draft (M10-T20, D-077). No link: the draft is gone.
// No mentions.
export function buildDraftDeletedMessage(draft: MsgDraft): WebhookMessage {
  return message(`Il draft${boldName(draft)} è stato eliminato.`, []);
}

// The message with SUPPRESS_NOTIFICATIONS when it is night (00:00–07:59
// local) for any player of the draft, or for all of them, per `rule`
// (A-001, A-042). A message for the whole table is silent for everyone or
// for nobody. Returns a new message; content and mentions are unchanged.
export function silentAtNight(
  built: WebhookMessage,
  timeZones: readonly string[],
  now: number,
  rule: NightSilenceRule = NIGHT_SILENCE_RULE,
): WebhookMessage {
  const atNight = (zone: string) => isNightHour(zone, now);
  const night =
    timeZones.length > 0 &&
    (rule === "all" ? timeZones.every(atNight) : timeZones.some(atNight));
  return SILENT_AT_NIGHT && night
    ? { ...built, flags: SUPPRESS_NOTIFICATIONS }
    : { ...built };
}

// Test message after linking the channel (M2-T4-AC3).
export function buildChannelLinkedMessage(group: {
  groupName: string;
}): WebhookMessage {
  return message(
    `Canale collegato al playgroup **${safeName(group.groupName)}**. Qui arriveranno le notifiche dei draft.`,
    [],
  );
}

// The result of a match and the standings (M10-T35, D-093). Pure; the caller
// applies silentAtNight.
export type ResultMessageInput = {
  kind: "reported" | "corrected";
  match: {
    round: number;
    homeUserId: string;
    awayUserId: string;
    status: "reported" | "not_played";
    gamesHome: number | null;
    gamesAway: number | null;
  };
  names: ReadonlyMap<string, string>;
  standings: readonly {
    rank: number;
    userId: string;
    points: number;
    matchesWon: number;
    matchesLost: number;
    matchesDrawn: number;
  }[];
  // This save ended the tournament.
  done: boolean;
  // `${baseUrl}/d/${id}/matches`
  link: string;
};

function joinNames(names: string[]): string {
  const bold = names.map((n) => `**${n}**`);
  const last = bold.pop() ?? "";
  return bold.length === 0 ? last : `${bold.join(", ")} e ${last}`;
}

export function buildResultMessage(input: ResultMessageInput): WebhookMessage {
  const { kind, match, names, standings, done, link } = input;
  const nameOf = (id: string) => names.get(id) ?? "";
  const home = safeName(nameOf(match.homeUserId));
  const away = safeName(nameOf(match.awayUserId));
  const turn = `(Turno ${String(match.round)})`;
  const played = match.status === "reported";
  const score = `${String(match.gamesHome ?? 0)}–${String(match.gamesAway ?? 0)}`;
  let head: string;
  if (done) {
    const winners = standings
      .filter((row) => row.rank === 1)
      .map((row) => safeName(nameOf(row.userId)));
    head = `Torneo finito! ${winners.length > 1 ? "Vincono" : "Vince"} ${joinNames(winners)}. Il replay è aperto.`;
  } else if (played) {
    head = `${kind === "corrected" ? "Risultato corretto:" : "Risultato:"} **${home}** ${score} **${away}** ${turn}`;
  } else {
    head = `${kind === "corrected" ? "Risultato corretto: partita non giocata," : "Partita non giocata:"} **${home}** – **${away}** ${turn}`;
  }
  const shown = standings.map((row) => blockName(nameOf(row.userId)));
  const nameWidth = Math.max(0, ...shown.map((n) => [...n].length));
  const pointsWidth = Math.max(
    0,
    ...standings.map((row) => String(row.points).length),
  );
  const rows = standings.map((row, i) => {
    const name = shown[i] ?? "";
    const padded = name + " ".repeat(nameWidth - [...name].length);
    return `${String(row.rank)}. ${padded}  ${String(row.points).padStart(pointsWidth)} pt  ${String(row.matchesWon)}-${String(row.matchesLost)}-${String(row.matchesDrawn)}`;
  });
  const block = `\n\`\`\`\n${rows.join("\n")}\n\`\`\``;
  return message(`${head}${block}${done ? `\n[Partite](${link})` : ""}`, []);
}

// At most this many users in the allowed_mentions of the match reminder
// (A-050).
export const MAX_MATCH_REMINDER_MENTIONS = 50;

export type ReminderMatch = {
  round: number;
  homeDiscordId: string;
  awayDiscordId: string;
};

// The match reminder (M10-T36, D-094, A-077): pending matches by round.
export function buildMatchReminderMessage(
  draft: MsgDraft,
  matches: readonly ReminderMatch[],
): WebhookMessage {
  const sorted = [...matches].sort((a, b) => a.round - b.round);
  const users = uniqueIds(
    sorted.flatMap((m) => [m.homeDiscordId, m.awayDiscordId]),
  ).slice(0, MAX_MATCH_REMINDER_MENTIONS);
  const header = `Partite da giocare${
    draft.name === null || draft.name.trim() === ""
      ? ""
      : ` nel draft **${safeName(draft.name)}**`
  }:`;
  return message(
    [
      header,
      ...sorted.map(
        (m) =>
          `${mention(m.homeDiscordId)} contro ${mention(m.awayDiscordId)} (Turno ${String(m.round)})`,
      ),
      `Inserite il risultato nell'app. [Partite](${draft.baseUrl}/d/${draft.id}/matches)`,
    ].join("\n"),
    users,
  );
}
