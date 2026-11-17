// «Impostazioni» page /impostazioni (D-066): the time zone (A-040). The saved
// zone and, when this phone is elsewhere, a button to save the phone zone. No
// free choice: the automatic send of D-038 would overwrite it.
import { useState } from "react";
import { putTimeZone, type User } from "../api";
import { HomeBackLink } from "../components/BackLink";
import { LoginGate } from "../components/LoginGate";
import {
  browserTimeZone,
  useExpireOnUnauthorized,
  useSession,
} from "../session";
import { currentTheme, setTheme, type Theme } from "../theme";

export function SettingsPage({ user }: { user: User | null }) {
  if (user === null) {
    return (
      <LoginGate
        path="/impostazioni"
        title="Impostazioni"
        text="Entra con Discord per vedere le impostazioni."
      />
    );
  }
  return (
    <section className="stack">
      <HomeBackLink />
      <h1>Impostazioni</h1>
      <TimeZoneSection user={user} />
      <ThemeSection />
      <LogoutButton />
    </section>
  );
}

function LogoutButton() {
  const { logout } = useSession();
  const [busy, setBusy] = useState(false);

  function onLogout(): void {
    setBusy(true);
    logout().catch(() => setBusy(false));
  }

  return (
    <button type="button" className="button" onClick={onLogout} disabled={busy}>
      Esci
    </button>
  );
}

function TimeZoneSection({ user }: { user: User }) {
  const { updateUser } = useSession();
  const expireOn401 = useExpireOnUnauthorized();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const phoneZone = browserTimeZone();

  function onUsePhoneZone(zone: string): void {
    setBusy(true);
    setFailed(false);
    putTimeZone(zone).then(
      (saved) => {
        setBusy(false);
        updateUser(saved);
      },
      (error: unknown) => {
        setBusy(false);
        if (!expireOn401(error)) {
          setFailed(true);
        }
      },
    );
  }

  return (
    <section className="stack" aria-label="Fuso orario">
      <p className="wrap-text">{`Fuso orario: ${user.timezone}`}</p>
      {phoneZone !== undefined && phoneZone !== user.timezone && (
        <button
          type="button"
          className="button wrap-text"
          onClick={() => onUsePhoneZone(phoneZone)}
          disabled={busy}
        >
          {`Usa il fuso di questo telefono (${phoneZone})`}
        </button>
      )}
      {failed && (
        <p role="alert" className="error">
          Non è stato possibile salvare il fuso orario.
        </p>
      )}
    </section>
  );
}

const THEME_CHOICES: readonly { theme: Theme; label: string }[] = [
  { theme: "light", label: "Chiaro" },
  { theme: "dark", label: "Scuro" },
];

// D-097: «Chiaro» or «Scuro», saved on this phone only (no request).
function ThemeSection() {
  const [theme, setThemeState] = useState<Theme>(currentTheme);

  function onChoose(choice: Theme): void {
    setTheme(choice);
    setThemeState(choice);
  }

  return (
    <section className="stack" aria-label="Tema">
      <h2>Tema</h2>
      <div className="theme-choice">
        {THEME_CHOICES.map(({ theme: choice, label }) => (
          <button
            key={choice}
            type="button"
            className={`button${theme === choice ? " button-selected" : ""}`}
            aria-pressed={theme === choice}
            onClick={() => onChoose(choice)}
          >
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
