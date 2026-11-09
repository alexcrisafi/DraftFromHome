import { describe, expect, it } from "vitest";
import { buildChannelLinkedMessage } from "../../src/notify/messages";

// Acceptance tests for M10-T15 part b (D-069, A-066): the test message sent
// after linking the channel (M2-T4-AC3) says «playgroup», not «gruppo».
// The name chosen by the users stays as it is (made harmless by safeName).

describe("M10-T15 channel linked message", () => {
  it("M10-T15-AC13: the Discord message is «Canale collegato al playgroup **X**. Qui arriveranno le notifiche dei draft.»", () => {
    const message = buildChannelLinkedMessage({ groupName: "Amici del cubo" });
    expect(message.content).toBe(
      "Canale collegato al playgroup **Amici del cubo**. Qui arriveranno le notifiche dei draft.",
    );
    expect(message.allowed_mentions).toEqual({ parse: [], users: [] });
  });

  it("M10-T15-AC12: the Discord message does not say «gruppo»; a user name with the word stays as it is", () => {
    const message = buildChannelLinkedMessage({
      groupName: "Gruppo del lunedì",
    });
    expect(message.content).toBe(
      "Canale collegato al playgroup **Gruppo del lunedì**. Qui arriveranno le notifiche dei draft.",
    );
    const withoutName = message.content.replace("Gruppo del lunedì", "");
    expect(withoutName).not.toMatch(/\bgrupp[oi]\b/i);
  });
});
