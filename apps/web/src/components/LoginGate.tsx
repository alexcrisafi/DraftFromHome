// A protected page seen without a session: saves the page for after the
// login (D-038) and shows the login.
import { useEffect } from "react";
import { saveReturnTo } from "../return-to";
import { LoginPanel } from "./LoginPanel";

export function LoginGate({
  path,
  title,
  text,
}: {
  path: string;
  title: string;
  text: string;
}) {
  useEffect(() => {
    saveReturnTo(path);
  }, [path]);

  return (
    <section className="stack">
      <h1>{title}</h1>
      <p>{text}</p>
      <LoginPanel />
    </section>
  );
}
