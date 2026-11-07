import { err, ok, type EngineResult } from "./errors";

/** One step in the life of a pack: a seat takes one card, or passes the pack. */
export type PackStep = "pick" | "pass";

function isPositiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 1;
}

/**
 * Steps of one pack (design "Passi di un pacchetto", D-023): `picksPerPass`
 * times "pick", then "pass", repeated until the pack is empty. `packSize`
 * must be an exact multiple of `picksPerPass`, so every pick group takes
 * exactly `picksPerPass` cards.
 *
 * The list always ends with "pass". When the pack is empty that last pass
 * moves nothing: the replay (M1-T4) must drop it.
 */
export function packSteps(
  packSize: number,
  picksPerPass: number,
): EngineResult<PackStep[]> {
  if (!isPositiveInteger(packSize)) {
    return err({ code: "INVALID_CONFIG", field: "packSize", value: packSize });
  }
  if (!isPositiveInteger(picksPerPass)) {
    return err({
      code: "INVALID_CONFIG",
      field: "picksPerPass",
      value: picksPerPass,
    });
  }
  if (packSize % picksPerPass !== 0) {
    return err({ code: "PACK_SIZE_NOT_MULTIPLE", packSize, picksPerPass });
  }

  const group: PackStep[] = [
    ...Array.from({ length: picksPerPass }, (): PackStep => "pick"),
    "pass",
  ];
  return ok(
    Array.from({ length: packSize / picksPerPass }, () => group).flat(),
  );
}

/**
 * Sizes of the pick groups of one pack, derived from `packSteps`: the number
 * of picks before each pass. With D-023 every group has `picksPerPass` cards.
 */
export function pickGroups(
  packSize: number,
  picksPerPass: number,
): EngineResult<number[]> {
  const steps = packSteps(packSize, picksPerPass);
  if (!steps.ok) {
    return steps;
  }

  const groups: number[] = [];
  let picks = 0;
  for (const step of steps.value) {
    if (step === "pick") {
      picks++;
    } else {
      groups.push(picks);
      picks = 0;
    }
  }
  return ok(groups);
}
