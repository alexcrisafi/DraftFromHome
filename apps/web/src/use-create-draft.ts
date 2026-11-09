// «Nuovo draft» of the group page and of the ☰ menu (M2-T5, M10-T3).
import { useState } from "react";
import { createDraft, type DraftView } from "./api";
import { useExpireOnUnauthorized } from "./session";

export function useCreateDraft(
  groupId: string,
  onCreated: (draft: DraftView) => void,
): { create: () => void; busy: boolean; failed: boolean } {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const expireOn401 = useExpireOnUnauthorized();

  function create(): void {
    setBusy(true);
    setFailed(false);
    createDraft(groupId).then(onCreated, (reason: unknown) => {
      setBusy(false);
      if (!expireOn401(reason)) {
        setFailed(true);
      }
    });
  }

  return { create, busy, failed };
}
