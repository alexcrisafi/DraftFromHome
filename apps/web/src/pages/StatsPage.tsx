// Group statistics /g/:id/stats (M8-T3; requirements: Statistiche; design:
// Statistiche, API dell'app; A-028..A-035, D-046). Totals over the done
// drafts of the group, one list per statistic: players with record, game
// win rate and deck colours; deck colour combinations; first picks; average
// pick position; main deck cards. Minimum samples and list lengths are in
// stats-view.ts (A-029). The statistics change only when a draft ends: no
// polling.
import { Fragment, type ReactNode } from "react";
import { Link } from "wouter";
import {
  getGroupStats,
  isApiError,
  type ColorStats,
  type GroupStats,
  type PlayerStats,
  type User,
} from "../api";
import { LoginGate } from "../components/LoginGate";
import { displayName } from "../names";
import { useExpireOnLoadError } from "../session";
import {
  averageText,
  countText,
  matchesOf,
  percentText,
  recordText,
  topFirstPicks,
  topMainCards,
  topPickOrder,
} from "../stats-view";
import { useLoad } from "../use-load";

const PAGE_TITLE = "Statistiche";
const EMPTY_TEXT = "Nessun draft concluso.";
const FEW_DATA_TEXT = "Ancora pochi dati.";
const COLOR_LEGEND = "W bianco, U blu, B nero, R rosso, G verde, C incolore";

export function StatsPage({
  groupId,
  user,
}: {
  groupId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/g/${groupId}/stats`}
        title={PAGE_TITLE}
        text="Entra con Discord per vedere le statistiche del gruppo."
      />
    );
  }
  return <StatsLoader groupId={groupId} />;
}

function StatsLoader({ groupId }: { groupId: string }) {
  const data = useLoad(`stats:${groupId}`, () => getGroupStats(groupId));
  useExpireOnLoadError(data.status === "error" ? data.error : undefined);

  // A 401 expires the session: the login gate replaces this page.
  if (
    data.status === "loading" ||
    (data.status === "error" && isApiError(data.error, 401))
  ) {
    return <p className="muted">Caricamento…</p>;
  }
  if (data.status === "error") {
    return <StatsError error={data.error} groupId={groupId} />;
  }
  return <StatsScreen groupId={groupId} stats={data.data} />;
}

// A missing group and a group of which the user is not a member are the
// same 404 (design: Permessi e sicurezza), as on the group page.
function StatsError({ error, groupId }: { error: unknown; groupId: string }) {
  if (isApiError(error, 404)) {
    return (
      <section className="stack">
        <h1>Gruppo non trovato</h1>
        <p>Il gruppo non esiste o non ne fai parte.</p>
        <Link href="/" className="text-link">
          Torna ai tuoi gruppi
        </Link>
      </section>
    );
  }
  return (
    <section className="stack">
      <h1>{PAGE_TITLE}</h1>
      <p role="alert" className="error">
        Non è stato possibile caricare le statistiche. Riprova più tardi.
      </p>
      <Link href={`/g/${groupId}`} className="text-link">
        Torna al gruppo
      </Link>
    </section>
  );
}

function StatsScreen({
  groupId,
  stats,
}: {
  groupId: string;
  stats: GroupStats;
}) {
  const header = (
    <section className="stack">
      <Link href={`/g/${groupId}`} className="text-link">
        ← Gruppo
      </Link>
      <h1>{PAGE_TITLE}</h1>
      {stats.players.length > 0 && (
        <p className="muted">Totali dei draft conclusi del gruppo.</p>
      )}
    </section>
  );
  // Only the players of done drafts are counted: none means no done draft.
  if (stats.players.length === 0) {
    return (
      <>
        {header}
        <p className="muted">{EMPTY_TEXT}</p>
      </>
    );
  }
  const firstPicks = topFirstPicks(stats.firstPicks);
  const pickOrder = topPickOrder(stats.pickOrder);
  const mainCards = topMainCards(stats.mainCards);
  return (
    <>
      {header}
      <StatsSection id="stats-players" title="Giocatori">
        <ul className="list">
          {stats.players.map((player) => (
            <PlayerRow key={player.userId} player={player} />
          ))}
        </ul>
        <p className="muted stats-note">V-P-S = vinte, pareggiate, perse</p>
        <p className="muted stats-note">{COLOR_LEGEND}</p>
      </StatsSection>
      <StatsSection id="stats-colors" title="Colori dei mazzi">
        {stats.colors.length === 0 ? (
          <p className="muted">Nessun mazzo segnato.</p>
        ) : (
          <ul className="list">
            {stats.colors.map((entry) => (
              <ColorRow key={entry.colors} entry={entry} />
            ))}
          </ul>
        )}
      </StatsSection>
      <StatsSection id="stats-first-picks" title="Primi pick">
        <CardList
          rows={firstPicks.map((entry) => ({
            key: entry.cardKey,
            name: entry.name,
            value: String(entry.count),
            unit: entry.count === 1 ? "volta" : "volte",
          }))}
        />
      </StatsSection>
      <StatsSection id="stats-pick-order" title="Posizione media di pick">
        <CardList
          rows={pickOrder.map((entry) => ({
            key: entry.cardKey,
            name: entry.name,
            label: "media",
            value: averageText(entry.avgPick),
            detail: countText(entry.picks, "pick", "pick"),
          }))}
        />
      </StatsSection>
      <StatsSection id="stats-main-cards" title="Carte nel main">
        <CardList
          rows={mainCards.map((entry) => ({
            key: entry.cardKey,
            name: entry.name,
            value: percentText(entry.winRate),
            unit: "vittorie",
            detail: countText(matchesOf(entry), "partita", "partite"),
          }))}
        />
      </StatsSection>
    </>
  );
}

function StatsSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="stack" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{title}</h2>
      {children}
    </section>
  );
}

function ColorChip({ colors }: { colors: string }) {
  return <span className="color-chip">{colors}</span>;
}

// The parts of a row are separated by a space in the text too, so that
// copied text and screen readers do not glue the numbers together; in the
// flex layout the space takes no room.
function Spaced({ children }: { children: ReactNode[] }) {
  const parts = children.filter(
    (child) => child !== false && child !== null && child !== undefined,
  );
  return parts.map((child, i) => (
    <Fragment key={i}>
      {i > 0 && " "}
      {child}
    </Fragment>
  ));
}

function PlayerRow({ player }: { player: PlayerStats }) {
  return (
    <li className="stats-row stats-player">
      <Spaced>
        <span className="stats-name">{displayName(player)}</span>
        {player.decks.length > 0 && (
          <span className="stats-chips" role="list" aria-label="Mazzi">
            <Spaced>
              {player.decks.map((deck) => (
                <span key={deck.draftId} role="listitem">
                  <ColorChip colors={deck.colors} />
                </span>
              ))}
            </Spaced>
          </span>
        )}
        <span className="stats-figures">
          <Spaced>
            <strong className="stats-figure">{recordText(player)}</strong>
            <span className="stats-figure">
              {percentText(player.gameWinRate)} game
            </span>
            <span className="stats-figure">
              {countText(player.drafts, "draft", "draft")}
            </span>
          </Spaced>
        </span>
      </Spaced>
    </li>
  );
}

function ColorRow({ entry }: { entry: ColorStats }) {
  return (
    <li className="stats-row stats-line">
      <Spaced>
        <ColorChip colors={entry.colors} />
        <span className="stats-figures">
          <Spaced>
            <span className="stats-figure">
              {countText(entry.decks, "mazzo", "mazzi")}
            </span>
            <strong className="stats-figure">{recordText(entry)}</strong>
            <span className="stats-figure">
              {percentText(entry.winRate)} vittorie
            </span>
          </Spaced>
        </span>
      </Spaced>
    </li>
  );
}

// A card row reads «<label> <value> <unit> · <detail>», e.g. «media 1,5 ·
// 2 pick», «100% vittorie · 3 partite», «2 volte».
type CardRow = {
  key: string;
  name: string;
  label?: string;
  value: string;
  unit?: string;
  detail?: string;
};

function CardList({ rows }: { rows: readonly CardRow[] }) {
  if (rows.length === 0) {
    return <p className="muted">{FEW_DATA_TEXT}</p>;
  }
  return (
    <ol className="list">
      {rows.map((row) => (
        <li key={row.key} className="stats-row stats-line">
          <span className="stats-name">{row.name}</span>{" "}
          <span className="stats-value">
            {row.label !== undefined && (
              <span className="muted">{row.label} </span>
            )}
            <strong>{row.value}</strong>
            {row.unit !== undefined && ` ${row.unit}`}
            {row.detail !== undefined && (
              <span className="muted"> · {row.detail}</span>
            )}
          </span>
        </li>
      ))}
    </ol>
  );
}
