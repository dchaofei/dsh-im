export function installWpsXiezuoStyles() {
  // The shared token-channel layout and the global ddt/dim styles already
  // cover the two-credential form. Keep this hook so the channel can add
  // WPS-specific styling without touching the shared sheet later.
  return () => {};
}
