// Matches screen /d/:id/matches (M7-T4; requirements: Partite e risultati,
// Classifica; A-002, A-003, A-025, D-041, D-043). The player's own matches,
// the standings and every match grouped by round. A player reports the
// result of an own pending match; the draft admin edits any match. The page
// refreshes every 30 seconds and on the return to the foreground, also
// after the end of the draft.
import { useCallback, useRef, useState } from "react";
import { Link } from "wouter";
import {
  ApiError,
  getDraft,
  getMatches,
  getPlayers,
  getStandings,
  isApiError,
  type DraftPlayer,
  type MatchView,
  type StandingRow,
  type User,
} from "../api";
import { EndScreenError } from "../components/EndScreenError";
import { LoginGate } from "../components/LoginGate";
import { MatchResultForm } from "../components/MatchResultForm";
import { StandingsTable } from "../components/StandingsTable";
import { displayName } from "../names";
import { useExpireOnLoadError, useExpireOnUnauthorized } from "../session";
import { useLoad } from "../use-load";
import { POLL_INTERVAL_MS, usePolling } from "../use-polling";

const PAGE_TITLE = "Partite e classifica";
const UNKNOWN_PLAYER = "Giocatore";

type Live = { matches: MatchView[]; standings: StandingRow[] };
type PageData = { adminUserId: string; players: DraftPlayer[]; live: Live };

async function loadLive(draftId: string): Promise<Live> {
  const [matches, standings] = await Promise.all([
    getMatches(draftId),
    getStandings(draftId),
  ]);
  return { matches, standings };
}

async function loadPage(draftId: string): Promise<PageData> {
  const [draft, players, live] = await Promise.all([
    getDraft(draftId),
    getPlayers(draftId),
    loadLive(draftId),
  ]);
  return { adminUserId: draft.adminUserId, players, live };
}

// «2–1», with « · 1 patta» / « · N patte»; «da giocare»; «non giocata».
export function resultText(match: MatchView): string {
  if (match.status === "pending") {
    return "da giocare";
  }
  if (match.status === "not_played") {
    return "non giocata";
  }
  const draws = match.gamesDraw ?? 0;
  const games = `${match.gamesHome ?? 0}–${match.gamesAway ?? 0}`;
  if (draws === 0) {
    return games;
  }
  return `${games} · ${draws} ${draws === 1 ? "patta" : "patte"}`;
}

function involves(match: MatchView, userId: string): boolean {
  return match.homeUserId === userId || match.awayUserId === userId;
}

// The matches by round, rounds in ascending order, API order inside.
function byRound(matches: readonly MatchView[]): [number, MatchView[]][] {
  const rounds = new Map<number, MatchView[]>();
  for (const match of matches) {
    const list = rounds.get(match.round) ?? [];
    list.push(match);
    rounds.set(match.round, list);
  }
  return [...rounds.entries()].sort(([a], [b]) => a - b);
}

export function MatchesPage({
  draftId,
  user,
}: {
  draftId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/d/${draftId}/matches`}
        title={PAGE_TITLE}
        text="Entra con Discord per vedere partite e classifica."
      />
    );
  }
  return <MatchesLoader draftId={draftId} user={user} />;
}

function MatchesLoader({ draftId, user }: { draftId: string; user: User }) {
  const data = useLoad(`matches:${draftId}`, () => loadPage(draftId));
  useExpireOnLoadError(data.status === "error" ? data.error : undefined);

  if (
    data.status === "loading" ||
    (data.status === "error" && isApiError(data.error, 401))
  ) {
    return <p className="muted">Caricamento…</p>;
  }
  if (data.status === "error") {
    return <MatchesError error={data.error} draftId={draftId} />;
  }
  return <MatchesScreen draftId={draftId} user={user} data={data.data} />;
}

function MatchesError({ error, draftId }: { error: unknown; draftId: string }) {
  if (error instanceof ApiError && error.status !== 409) {
    return (
      <EndScreenError
        error={error}
        draftId={draftId}
        forbiddenTitle={PAGE_TITLE}
        forbiddenText="Non puoi vedere le partite di questo draft."
      />
    );
  }
  return (
    <section className="stack">
      <h1>{PAGE_TITLE}</h1>
      {error instanceof ApiError ? (
        <p>Le partite arrivano quando il draft è finito.</p>
      ) : (
        <p role="alert" className="error">
          Non è stato possibile caricare le partite. Riprova più tardi.
        </p>
      )}
      <Link href={`/d/${draftId}`} className="text-link">
        Vai al tavolo
      </Link>
    </section>
  );
}

type Notice = { key: string; text: string };

function MatchesScreen({
  draftId,
  user,
  data,
}: {
  draftId: string;
  user: User;
  data: PageData;
}) {
  const [live, setLive] = useState<Live>(data.live);
  // The row whose form is open: "<section>:<match id>".
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const expireOn401 = useExpireOnUnauthorized();
  // Latest request wins (polling, D-041).
  const ticket = useRef(0);

  const reload = useCallback(() => {
    const mine = ++ticket.current;
    loadLive(draftId).then(
      (next) => {
        if (ticket.current === mine) {
          setLive(next);
        }
      },
      // A failed refresh keeps the last data; the next tick tries again.
      (reason: unknown) => expireOn401(reason),
    );
  }, [draftId, expireOn401]);

  usePolling(reload, POLL_INTERVAL_MS);

  const names = new Map(
    data.players.map((player) => [player.userId, displayName(player)]),
  );
  const nameOf = (userId: string): string =>
    names.get(userId) ?? UNKNOWN_PLAYER;
  const isAdmin = data.adminUserId === user.id;
  const isPlayer = data.players.some((player) => player.userId === user.id);
  const mine = live.matches.filter((match) => involves(match, user.id));

  function open(key: string): void {
    setOpenKey(key);
    setNotice(null);
  }

  function saved(match: MatchView): void {
    setLive((current) => ({
      ...current,
      matches: current.matches.map((m) => (m.id === match.id ? match : m)),
    }));
    setOpenKey(null);
    reload();
  }

  function conflict(key: string, match: MatchView | undefined): void {
    setNotice({
      key,
      text:
        match === undefined
          ? "Risultato già inserito."
          : `Risultato già inserito: ${resultText(match)}`,
    });
    setOpenKey(null);
    reload();
  }

  function row(section: string, match: MatchView, showRound: boolean) {
    const key = `${section}:${match.id}`;
    return (
      <MatchRow
        key={match.id}
        match={match}
        homeName={nameOf(match.homeUserId)}
        awayName={nameOf(match.awayUserId)}
        showRound={showRound}
        canReport={match.status === "pending" && involves(match, user.id)}
        canEdit={isAdmin}
        formOpen={openKey === key}
        notice={notice?.key === key ? notice.text : null}
        onOpen={() => open(key)}
        onClose={() => setOpenKey(null)}
        onSaved={saved}
        onConflict={(m) => conflict(key, m)}
      />
    );
  }

  return (
    <>
      <section className="stack">
        <Link href={`/d/${draftId}`} className="text-link">
          ← Tavolo
        </Link>
        <h1>{PAGE_TITLE}</h1>
      </section>
      {isPlayer && (
        <section className="stack" aria-labelledby="matches-mine-title">
          <h2 id="matches-mine-title">Le tue partite</h2>
          {mine.length === 0 ? (
            <p className="muted">Nessuna partita.</p>
          ) : (
            <ul className="list">
              {mine.map((match) => row("mine", match, true))}
            </ul>
          )}
        </section>
      )}
      <section className="stack" aria-labelledby="matches-standings-title">
        <h2 id="matches-standings-title">Classifica</h2>
        <StandingsTable rows={live.standings} nameOf={nameOf} />
        <p className="muted">
          3 punti per la vittoria, 1 per il pareggio. A parità di punti conta la
          percentuale di game vinte.
        </p>
      </section>
      <section className="stack" aria-labelledby="matches-all-title">
        <h2 id="matches-all-title">Tutte le partite</h2>
        {byRound(live.matches).map(([round, matches]) => (
          <div key={round} className="stack-tight">
            <h3 className="round-title">Turno {round}</h3>
            <ul className="list">
              {matches.map((match) => row("all", match, false))}
            </ul>
          </div>
        ))}
      </section>
    </>
  );
}

function MatchRow({
  match,
  homeName,
  awayName,
  showRound,
  canReport,
  canEdit,
  formOpen,
  notice,
  onOpen,
  onClose,
  onSaved,
  onConflict,
}: {
  match: MatchView;
  homeName: string;
  awayName: string;
  showRound: boolean;
  canReport: boolean;
  canEdit: boolean;
  formOpen: boolean;
  notice: string | null;
  onOpen: () => void;
  onClose: () => void;
  onSaved: (match: MatchView) => void;
  onConflict: (match: MatchView | undefined) => void;
}) {
  return (
    <li
      className="match stack-tight"
      data-testid="match"
      data-match-id={match.id}
      data-status={match.status}
    >
      <div className="match-head">
        <span className="match-pair">
          {homeName} – {awayName}
        </span>
        <span className="match-result">{resultText(match)}</span>
      </div>
      {(showRound || match.editedByAdminAt !== null) && (
        <p className="muted match-meta">
          {showRound && `Turno ${match.round}`}
          {showRound && match.editedByAdminAt !== null && " · "}
          {match.editedByAdminAt !== null && "modificato dall'admin"}
        </p>
      )}
      {!formOpen && (canReport || canEdit) && (
        <div className="match-actions">
          {canReport && (
            <button
              type="button"
              className="button button-small button-primary"
              onClick={onOpen}
            >
              Inserisci risultato
            </button>
          )}
          {canEdit && (
            <button
              type="button"
              className="button button-small"
              onClick={onOpen}
            >
              Modifica
            </button>
          )}
        </div>
      )}
      {formOpen && (
        <MatchResultForm
          match={match}
          homeName={homeName}
          awayName={awayName}
          onSaved={onSaved}
          onConflict={onConflict}
          onCancel={onClose}
        />
      )}
      {notice !== null && (
        <p role="alert" className="error">
          {notice}
        </p>
      )}
    </li>
  );
}
