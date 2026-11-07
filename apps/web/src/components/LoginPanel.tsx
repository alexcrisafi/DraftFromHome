// Login: a plain link to the Discord OAuth flow (D-038). With the Vite dev
// server there is also a form for /auth/dev-login (D-020).
const DEV_USER_PATTERN = "[a-z0-9_.]{2,32}";

export function LoginPanel() {
  return (
    <div className="stack">
      <a className="button button-primary" href="/auth/discord/login">
        Entra con Discord
      </a>
      {import.meta.env.DEV && (
        <form className="dev-login stack" method="get" action="/auth/dev-login">
          <label className="field">
            <span className="field-label">Utente di prova</span>
            <input
              name="user"
              required
              pattern={DEV_USER_PATTERN}
              autoCapitalize="none"
              autoComplete="off"
              placeholder="alice"
            />
          </label>
          <button className="button" type="submit">
            Entra come (dev)
          </button>
        </form>
      )}
    </div>
  );
}
