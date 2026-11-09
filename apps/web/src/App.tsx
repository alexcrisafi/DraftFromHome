// Routes of the web app (D-038). The API status stays in the footer of every
// page (M0-T2).
import { Route, Switch } from "wouter";
import type { User } from "./api";
import { Header } from "./components/Header";
import { HealthStatus } from "./components/HealthStatus";
import { DeckPage } from "./pages/DeckPage";
import { DraftPage } from "./pages/DraftPage";
import { GroupPage } from "./pages/GroupPage";
import { HomePage } from "./pages/HomePage";
import { InvitePage } from "./pages/InvitePage";
import { NewGroupPage } from "./pages/NewGroupPage";
import { MatchesPage } from "./pages/MatchesPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { PickPage } from "./pages/PickPage";
import { PoolPage } from "./pages/PoolPage";
import { PoolsPage } from "./pages/PoolsPage";
import { ReplayPage } from "./pages/ReplayPage";
import { SettingsPage } from "./pages/SettingsPage";
import { StatsPage } from "./pages/StatsPage";
import { SessionProvider, useSession } from "./session";

export function App() {
  return (
    <SessionProvider>
      <div className="app">
        <Content />
        <HealthStatus />
      </div>
    </SessionProvider>
  );
}

function Content() {
  const { session } = useSession();

  if (session.status === "loading") {
    return (
      <main className="main">
        <p className="muted">Caricamento…</p>
      </main>
    );
  }
  if (session.status === "error") {
    return (
      <main className="main">
        <h1>DraftFromHome</h1>
        <p role="alert" className="error">
          Non riesco a contattare il server. Ricarica la pagina tra poco.
        </p>
      </main>
    );
  }
  const user = session.status === "user" ? session.user : null;
  return (
    <>
      {user !== null && <Header user={user} />}
      <main className="main">
        <Routes user={user} />
      </main>
    </>
  );
}

function Routes({ user }: { user: User | null }) {
  return (
    <Switch>
      <Route path="/">
        <HomePage user={user} />
      </Route>
      <Route path="/gruppi/nuovo">
        <NewGroupPage user={user} />
      </Route>
      <Route path="/impostazioni">
        <SettingsPage user={user} />
      </Route>
      <Route path="/g/:id/stats">
        {(params) => (
          <StatsPage key={params.id} groupId={params.id} user={user} />
        )}
      </Route>
      <Route path="/g/:id">
        {(params) => (
          <GroupPage key={params.id} groupId={params.id} user={user} />
        )}
      </Route>
      <Route path="/d/:id/pick">
        {(params) => (
          <PickPage key={params.id} draftId={params.id} user={user} />
        )}
      </Route>
      <Route path="/d/:id/pool">
        {(params) => (
          <PoolPage key={params.id} draftId={params.id} user={user} />
        )}
      </Route>
      <Route path="/d/:id/pools">
        {(params) => (
          <PoolsPage key={params.id} draftId={params.id} user={user} />
        )}
      </Route>
      <Route path="/d/:id/deck">
        {(params) => (
          <DeckPage key={params.id} draftId={params.id} user={user} />
        )}
      </Route>
      <Route path="/d/:id/matches">
        {(params) => (
          <MatchesPage key={params.id} draftId={params.id} user={user} />
        )}
      </Route>
      <Route path="/d/:id/replay">
        {(params) => (
          <ReplayPage key={params.id} draftId={params.id} user={user} />
        )}
      </Route>
      <Route path="/d/:id">
        {(params) => (
          <DraftPage key={params.id} draftId={params.id} user={user} />
        )}
      </Route>
      <Route path="/invite/:token">
        {(params) => (
          <InvitePage key={params.token} token={params.token} user={user} />
        )}
      </Route>
      <Route>
        <NotFoundPage />
      </Route>
    </Switch>
  );
}
