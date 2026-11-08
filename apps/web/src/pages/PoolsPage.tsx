// Lists screen /d/:id/pools (M6-T4 T4a; requirements: Fine del draft; A-006,
// A-024, D-042). For the draft admin: every player's cards in pick order,
// and «Scarica liste», a text file built by the browser.
import { poolText } from "@mtg-draft/shared";
import { Link } from "wouter";
import { getPools, isApiError, type PlayerPool, type User } from "../api";
import { EndScreenError } from "../components/EndScreenError";
import { LoginGate } from "../components/LoginGate";
import { displayName } from "../names";
import { useExpireOnLoadError } from "../session";
import { useLoad } from "../use-load";

// For each player in seat order: `// <name>`, the cards in pick order, an
// empty line (D-042).
export function poolsText(players: readonly PlayerPool[]): string {
  return players
    .map(
      (player) =>
        `// ${displayName(player)}\n${poolText(player.cards.map((card) => card.name))}\n`,
    )
    .join("");
}

function download(fileName: string, text: string): void {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  // Later: some browsers read the URL after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function PoolsPage({
  draftId,
  user,
}: {
  draftId: string;
  user: User | null;
}) {
  if (user === null) {
    return (
      <LoginGate
        path={`/d/${draftId}/pools`}
        title="Liste di tutti"
        text="Entra con Discord per vedere le liste dei giocatori."
      />
    );
  }
  return <PoolsLoader draftId={draftId} />;
}

function PoolsLoader({ draftId }: { draftId: string }) {
  const pools = useLoad(`pools:${draftId}`, () => getPools(draftId));
  useExpireOnLoadError(pools.status === "error" ? pools.error : undefined);

  if (
    pools.status === "loading" ||
    (pools.status === "error" && isApiError(pools.error, 401))
  ) {
    return <p className="muted">Caricamento…</p>;
  }
  if (pools.status === "error") {
    return (
      <EndScreenError
        error={pools.error}
        draftId={draftId}
        forbiddenTitle="Liste non disponibili"
        forbiddenText="Le liste di tutti sono per l'admin del draft. Se l'admin gioca, le vede a draft finito."
      />
    );
  }
  return <PoolsScreen draftId={draftId} players={pools.data} />;
}

function PoolsScreen({
  draftId,
  players,
}: {
  draftId: string;
  players: PlayerPool[];
}) {
  return (
    <>
      <section className="stack">
        <Link href={`/d/${draftId}`} className="text-link">
          ← Tavolo
        </Link>
        <h1>Liste di tutti</h1>
        <p className="muted">Le carte di ogni giocatore, in ordine di pick.</p>
        <button
          className="button button-primary"
          type="button"
          onClick={() => download(`liste-${draftId}.txt`, poolsText(players))}
        >
          Scarica liste
        </button>
      </section>
      {players.map((player) => {
        const headingId = `pools-seat-${player.seatNo}`;
        return (
          <section
            key={player.userId}
            className="stack"
            aria-labelledby={headingId}
          >
            <h2 id={headingId}>{displayName(player)}</h2>
            {player.cards.length === 0 ? (
              <p className="muted">Nessuna carta.</p>
            ) : (
              <ol className="pool-names">
                {player.cards.map((card, index) => (
                  <li key={`${card.cardIdx}-${index}`} data-testid="card-name">
                    {card.name}
                  </li>
                ))}
              </ol>
            )}
          </section>
        );
      })}
    </>
  );
}
