// Initials instead of the Discord avatar: no images from external hosts
// (D-038).
function initials(name: string): string {
  const words = name
    .split(/[\s_.-]+/)
    .filter((word) => word !== "")
    .slice(0, 2);
  const letters = words.map((word) => Array.from(word)[0] ?? "").join("");
  return (letters || "?").toUpperCase();
}

export function Avatar({ name }: { name: string }) {
  return (
    <span className="avatar" aria-hidden="true">
      {initials(name)}
    </span>
  );
}
