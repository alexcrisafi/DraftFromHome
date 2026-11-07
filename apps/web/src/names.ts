// The name the app shows for a Discord user: global name, else username.
export function displayName(user: {
  username: string;
  displayName: string | null;
}): string {
  return user.displayName ?? user.username;
}
