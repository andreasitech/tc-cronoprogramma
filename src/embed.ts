/** true quando la pagina è dentro l'iframe di Trimble Connect */
export function isEmbedded(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true; // accesso a window.top bloccato = siamo in un iframe cross-origin
  }
}
